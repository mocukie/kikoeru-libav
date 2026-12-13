// 套件的 smoke test（由 build.sh 在 build image 內執行）：把解開的 tgz 當成已安裝的 @kikoeru/libav，只透過 exports 載入。
// 以使用端 bundle 後的方式建立 noworker 的 instance（自己 import glue、compile wasm，再以 factory 交給 frontend），
// 對每個媒體檔 demux、解碼並經 filter graph 輸出 fltp，也確認 libavjs-accessors.patch 加入的函式可用。
// 媒體涵蓋 fragments.txt 的每個 demuxer 與 decoder，缺少時失敗。
// 另外確認 manifest、NOTICE 與授權全文：manifest 的 tag 與 dist/ 每個檔案的 sha256 一致，授權全文與上游原文的 bytes 相同。
// 用法：node smoke.mjs <Release tag> <媒體目錄> <fragments.txt> <上游的 LGPL 全文>
// 本檔要放在 node_modules/@kikoeru/libav 的上一層目錄執行。
// 媒體由 build.sh 產生：每個檔案 1 秒、48 kHz stereo、振幅約 0.09 的正弦波；multi.mka 的兩軌分別是 default 與 forced，容器時間從 1 秒開始。
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as libavjs from '@kikoeru/libav';

const [tag, mediaDir, fragmentsFile, lgplText] = process.argv.slice(2);
const failures = [];

function check(ok, message) {
  if (!ok) failures.push(message);
}

/** 透過 exports 解析 subpath，回傳實體檔的路徑。 */
const resolveExport = (subpath) => fileURLToPath(import.meta.resolve(`@kikoeru/libav${subpath}`));

// manifest：tag 與實際檔案的 sha256。
const manifest = JSON.parse(await readFile(resolveExport('/manifest'), 'utf8'));
check(manifest.tag === tag, `manifest 的 tag 是 ${manifest.tag}，不是 ${tag}`);
check(
  typeof manifest.releaseUrl === 'string' && manifest.releaseUrl.endsWith(`/releases/tag/${tag}`),
  `manifest 的 releaseUrl 是 ${manifest.releaseUrl}`,
);
// manifest 列出 dist/ 的每個檔案（含型別），sha256 與實際的 bytes 一致。
const dist = join(dirname(resolveExport('/manifest')), 'dist');
const distFiles = (await readdir(dist)).sort();
check(
  JSON.stringify(Object.keys(manifest.files).sort()) === JSON.stringify(distFiles),
  `manifest 的檔案（${Object.keys(manifest.files).join(', ')}）與 dist/（${distFiles.join(', ')}）不符`,
);
for (const file of distFiles) {
  const sha256 = createHash('sha256')
    .update(await readFile(join(dist, file)))
    .digest('hex');
  check(manifest.files[file] === sha256, `dist/${file} 的 sha256 與 manifest 不符`);
}
for (const subpath of ['', '/binary', '/glue']) {
  const path = resolveExport(subpath);
  check(
    dirname(path) === dist && distFiles.includes(basename(path)),
    `@kikoeru/libav${subpath} 不是 dist/ 內的檔案`,
  );
}

// NOTICE 與授權全文。
const notice = await readFile(resolveExport('/notice'), 'utf8');
check(
  notice.includes(tag) && notice.includes(manifest.releaseUrl),
  'NOTICE 沒有寫明 tag 與 Release 的 URL',
);
const license = await readFile(resolveExport('/license'));
check(license.equals(await readFile(lgplText)), '@kikoeru/libav/license 與上游的 LGPL 全文不同');

// glue 開頭的 license header 列出編進 wasm 的授權（NOTICE 指向它）。
const glueUrl = import.meta.resolve('@kikoeru/libav/glue');
const glueHead = (await readFile(fileURLToPath(glueUrl), 'utf8')).slice(0, 4096);
check(
  glueHead.startsWith('/*!') && glueHead.includes('GNU LESSER GENERAL PUBLIC LICENSE'),
  'glue 開頭沒有 license header',
);

const { default: glue } = await import(glueUrl);
const wasm = await WebAssembly.compile(await readFile(resolveExport('/binary')));
const libav = await libavjs.LibAV({
  noworker: true,
  factory: (options) =>
    glue({
      ...options,
      instantiateWasm(imports, receive) {
        // glue 沒有回報失敗的途徑，失敗時直接結束，不讓 smoke test 一直等下去。
        WebAssembly.instantiate(wasm, imports).then(receive, (error) => {
          console.error(error);
          process.exit(1);
        });
        return {};
      },
    }),
});

const SAMPLE_RATE = 48000;
const AV_DISPOSITION_DEFAULT = 0x1;
const AV_DISPOSITION_FORCED = 0x40;

/** libav.js 以 lo／hi 兩個 32-bit 數字表示 int64。 */
function int64(lo, hi) {
  return hi * 2 ** 32 + (lo >>> 0);
}

/** 解碼一條音軌：前半與後半之間以 avfilter_graph_send_command 改 atempo（patch 加入的函式）。 */
async function decode(stream, packets) {
  const [, ctx, pkt, frame] = await libav.ff_init_decoder(stream.codec_id, {
    codecpar: stream.codecpar,
  });
  // 沒有 channel mask 的 WAV（例如 IEEE float）layout 未指定，abuffer 不收，依聲道數補上預設值。
  const mask = await libav.AVCodecContext_channel_layoutmask(ctx);
  const channels = await libav.AVCodecContext_channels(ctx);
  const io = {
    sample_rate: await libav.AVCodecContext_sample_rate(ctx),
    channel_layout: mask || (channels === 1 ? 0x4 : 0x3),
  };
  // libav.js 的 ff_init_filter_graph 把 sample_fmt 為 0（u8）當成未指定而改用 flt，所以 u8 以名稱傳入。
  const sampleFormat = await libav.AVCodecContext_sample_fmt(ctx);
  const [graph, src, sink] = await libav.ff_init_filter_graph(
    'atempo=1',
    { ...io, sample_fmt: sampleFormat === libav.AV_SAMPLE_FMT_U8 ? 'u8' : sampleFormat },
    { ...io, sample_fmt: libav.AV_SAMPLE_FMT_FLTP },
  );
  const half = Math.floor(packets.length / 2);
  const first = await libav.ff_decode_filter_multi(
    ctx,
    src,
    sink,
    pkt,
    frame,
    packets.slice(0, half),
  );
  const command = await libav.avfilter_graph_send_command(graph, 'atempo', 'tempo', '1', 0, 0, 0);
  const rest = await libav.ff_decode_filter_multi(
    ctx,
    src,
    sink,
    pkt,
    frame,
    packets.slice(half),
    true,
  );
  await libav.avfilter_graph_free_js(graph);
  await libav.ff_free_decoder(ctx, pkt, frame);

  const frames = [...first, ...rest];
  let peak = 0;
  for (const f of frames)
    for (const plane of f.data) for (const s of plane) peak = Math.max(peak, Math.abs(s));
  return {
    command,
    samples: frames.reduce((sum, f) => sum + f.nb_samples, 0),
    formats: new Set(frames.map((f) => f.format)),
    rates: new Set(frames.map((f) => f.sample_rate)),
    peak,
  };
}

/** fragments.txt 中某種 fragment（demuxer、decoder）的名稱。 */
const fragmentsText = await readFile(fragmentsFile, 'utf8');
const fragments = (kind) =>
  fragmentsText
    .split('\n')
    .map((line) => line.replace(/#.*/, '').trim())
    .filter((line) => line.startsWith(`${kind}-`))
    .map((line) => line.slice(kind.length + 1));
/** 測到的容器格式名稱（FFmpeg 的別名以逗號分隔）與 codec 名稱。 */
const formatsSeen = new Set();
const codecsSeen = new Set();

const files = (await readdir(mediaDir)).sort();
check(files.length > 0, `${mediaDir} 沒有媒體檔`);
for (const file of files) {
  await libav.writeFile(file, new Uint8Array(await readFile(join(mediaDir, file))));
  const [fmt, streams] = await libav.ff_init_demuxer_file(file);
  const pkt = await libav.av_packet_alloc();
  const [, packets] = await libav.ff_read_frame_multi(fmt, pkt);
  const audio = streams.filter((s) => s.codec_type === libav.AVMEDIA_TYPE_AUDIO);
  check(audio.length > 0, `${file}：沒有音軌`);

  // 容器格式名稱的 accessor（libavjs-accessors.patch 加入）。
  const formatName = await libav.AVInputFormat_name(await libav.AVFormatContext_iformat(fmt));
  check(
    typeof formatName === 'string' && formatName.length > 0,
    `${file}：容器格式名稱是 ${formatName}`,
  );
  if (file === 'multi.mka') {
    check(formatName === 'matroska,webm', `multi.mka：容器格式名稱是 ${formatName}`);
  }
  for (const name of String(formatName).split(',')) formatsSeen.add(name);

  if (file === 'aac.mp4') {
    const video = streams.find((s) => s.codec_type === libav.AVMEDIA_TYPE_VIDEO);
    check(video, `${file}：沒有視訊軌`);
    if (video) {
      const num = await libav.AVStream_avg_frame_rate_num(video.ptr);
      const den = await libav.AVStream_avg_frame_rate_den(video.ptr);
      check(num === 30000 && den === 1001, `${file}：avg_frame_rate 是 ${num}/${den}`);
    }
  }

  for (const stream of audio) {
    const codec = await libav.avcodec_get_name(stream.codec_id);
    const label = `${file} #${stream.index}（${codec}）`;
    if (file === 'flac.flac') {
      const bits = await libav.AVCodecParameters_bits_per_raw_sample(stream.codecpar);
      check(bits === 16, `${label}：bits_per_raw_sample 是 ${bits}`);
    }
    const result = await decode(stream, packets[stream.index] ?? []);
    // 開頭的 priming 與結尾的 padding 不一定被裁掉（ADTS 等），容許 ±10%。
    check(
      Math.abs(result.samples - SAMPLE_RATE) <= SAMPLE_RATE * 0.1,
      `${label}：解出 ${result.samples} 個 sample`,
    );
    check(
      result.formats.size === 1 && result.formats.has(libav.AV_SAMPLE_FMT_FLTP),
      `${label}：輸出不是 fltp`,
    );
    check(
      result.rates.size === 1 && result.rates.has(SAMPLE_RATE),
      `${label}：取樣率不是 ${SAMPLE_RATE}`,
    );
    check(result.peak > 0.05, `${label}：輸出是靜音（peak ${result.peak}）`);
    check(result.command === 0, `${label}：avfilter_graph_send_command 回傳 ${result.command}`);
    codecsSeen.add(codec);
    console.log(`${label}：${result.samples} samples，peak ${result.peak.toFixed(2)}`);
  }

  if (file === 'multi.mka') {
    const disposition = await Promise.all(audio.map((s) => libav.AVStream_disposition(s.ptr)));
    check(
      disposition.length === 2 &&
        (disposition[0] & AV_DISPOSITION_DEFAULT) !== 0 &&
        (disposition[1] & AV_DISPOSITION_FORCED) !== 0,
      `multi.mka：disposition 是 ${disposition.join(', ')}`,
    );
    for (const s of audio) {
      const start = int64(
        await libav.AVStream_start_time(s.ptr),
        await libav.AVStream_start_timehi(s.ptr),
      );
      const seconds = (start * s.time_base_num) / s.time_base_den;
      check(Math.abs(seconds - 1) < 0.05, `multi.mka #${s.index}：start_time 是 ${seconds} 秒`);
    }
  }

  // AVIOContext 的 accessor：讀取被中止後，使用端以 setter 把 error／eof_reached 清為 0。
  const pb = await libav.AVFormatContext_pb(fmt);
  for (const [field, value] of [
    ['error', -1],
    ['eof_reached', 1],
  ]) {
    await libav[`AVIOContext_${field}_s`](pb, value);
    const set = await libav[`AVIOContext_${field}`](pb);
    await libav[`AVIOContext_${field}_s`](pb, 0);
    const cleared = await libav[`AVIOContext_${field}`](pb);
    check(
      set === value && cleared === 0,
      `${file}：AVIOContext_${field} 讀寫不一致（${set}、${cleared}）`,
    );
  }

  await libav.av_packet_free_js(pkt);
  await libav.avformat_close_input_js(fmt);
  await libav.unlink(file);
}

// 每個 demuxer 與 decoder 都要測到。fragment 名稱與 FFmpeg 回報的名稱不同的只有這兩個。
const DEMUXER_FORMAT = { wavpack: 'wv' };
const DECODER_CODEC = { mp3float: 'mp3' };
check(
  fragments('demuxer').length > 0 && fragments('decoder').length > 0,
  `${fragmentsFile} 沒有 demuxer 或 decoder`,
);
for (const demuxer of fragments('demuxer')) {
  const format = DEMUXER_FORMAT[demuxer] ?? demuxer;
  check(formatsSeen.has(format), `沒有測到 demuxer-${demuxer}（格式 ${format}）的媒體`);
}
for (const decoder of fragments('decoder')) {
  const codec = DECODER_CODEC[decoder] ?? decoder;
  check(codecsSeen.has(codec), `沒有測到 decoder-${decoder}（codec ${codec}）的媒體`);
}

// 中止讀取後清掉 block reader device 的錯誤要用這個函式（libav.js 本身就有，確認 variant 有包含）。
check(typeof libav.ff_block_reader_dev_send === 'function', '沒有 ff_block_reader_dev_send');

libav.terminate();
if (failures.length > 0) {
  console.error(`smoke test 失敗：\n${failures.map((f) => `- ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(`smoke test 通過：${files.length} 個檔案`);
