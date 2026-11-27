// Ajustes de SDP.

import { AUDIO_BITRATE, VIDEO_START_BITRATE_KBPS, type VideoCodec } from './config';

const EOL = '\r\n';

interface MediaSection {
  /** índice da linha `m=` */
  start: number;
  /** índice da próxima linha `m=` (ou fim) */
  end: number;
}

function findSection(lines: string[], kind: 'audio' | 'video'): MediaSection | null {
  const start = lines.findIndex((l) => l.startsWith(`m=${kind} `));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith('m='));
  if (end < 0) end = lines.length;
  return { start, end };
}

/** payload type → nome do codec (maiúsculo), na seção. */
function codecsIn(lines: string[], section: MediaSection): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = section.start; i < section.end; i++) {
    const m = /^a=rtpmap:(\d+) ([\w-]+)\//.exec(lines[i]!);
    if (m) map.set(m[1]!, m[2]!.toUpperCase());
  }
  return map;
}

function fmtpIndex(lines: string[], section: MediaSection, pt: string): number {
  for (let i = section.start; i < section.end; i++) {
    if (lines[i]!.startsWith(`a=fmtp:${pt} `)) return i;
  }
  return -1;
}

function fmtpParams(line: string | undefined): Record<string, string> {
  const params: Record<string, string> = {};
  const body = line?.replace(/^a=fmtp:\d+ /, '') ?? '';
  for (const part of body.split(';')) {
    const [key, value] = part.split('=');
    if (key?.trim()) params[key.trim()] = (value ?? '').trim();
  }
  return params;
}

function serialize(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(';');
}

/** Mescla parâmetros na linha `a=fmtp:<pt>` (cria a linha se não existir). */
function setFmtp(lines: string[], section: MediaSection, pt: string, wanted: Record<string, string>): void {
  const idx = fmtpIndex(lines, section, pt);
  if (idx >= 0) {
    lines[idx] = `a=fmtp:${pt} ${serialize({ ...fmtpParams(lines[idx]), ...wanted })}`;
    return;
  }
  const rtpmap = lines.findIndex((l, i) => i > section.start && i < section.end && l.startsWith(`a=rtpmap:${pt} `));
  if (rtpmap >= 0) {
    lines.splice(rtpmap + 1, 0, `a=fmtp:${pt} ${serialize(wanted)}`);
    section.end++;
  }
}

function edit(sdp: string, fn: (lines: string[]) => void): string {
  const lines = sdp.split(EOL);
  fn(lines);
  return lines.join(EOL);
}

/**
 * Liga Opus estéreo em alta qualidade: `stereo=1; sprop-stereo=1; maxaveragebitrate`.
 * Precisa ser aplicado nos dois lados (oferta do host e resposta do espectador),
 * porque o encoder do host só manda estéreo se a resposta pedir `stereo=1`.
 */
export function tuneOpus(sdp: string, bitrate: number = AUDIO_BITRATE): string {
  return edit(sdp, (lines) => {
    const section = findSection(lines, 'audio');
    if (!section) return;
    for (const [pt, name] of codecsIn(lines, section)) {
      if (name === 'OPUS') {
        setFmtp(lines, section, pt, { stereo: '1', 'sprop-stereo': '1', maxaveragebitrate: String(bitrate) });
      }
    }
  });
}

/** Perfil H.264 preferido: High > Main > Constrained Baseline > Baseline; packetization-mode=1 antes. */
function h264Rank(params: Record<string, string>): number {
  const profile = (params['profile-level-id'] ?? '').toLowerCase().slice(0, 4);
  const byProfile = profile === '6400' ? 0 : profile === '4d00' ? 1 : profile === '42e0' ? 2 : 3;
  return byProfile * 2 + (params['packetization-mode'] === '1' ? 0 : 1);
}

/**
 * Coloca o codec escolhido (e o RTX dele) na frente da linha `m=video` da oferta.
 * O espectador responde com o primeiro codec da lista que ele suportar.
 */
export function preferVideoCodec(sdp: string, codec: VideoCodec): string {
  return edit(sdp, (lines) => {
    const section = findSection(lines, 'video');
    if (!section) return;
    const codecs = codecsIn(lines, section);
    const header = lines[section.start]!.split(' ');
    const pts = header.slice(3);

    let preferred = pts.filter((pt) => codecs.get(pt) === codec);
    if (!preferred.length) return;
    if (codec === 'H264') {
      preferred = [...preferred].sort(
        (a, b) =>
          h264Rank(fmtpParams(lines[fmtpIndex(lines, section, a)])) -
          h264Rank(fmtpParams(lines[fmtpIndex(lines, section, b)])),
      );
    }
    const rtx = pts.filter((pt) => {
      if (codecs.get(pt) !== 'RTX') return false;
      const apt = fmtpParams(lines[fmtpIndex(lines, section, pt)])['apt'];
      return apt !== undefined && preferred.includes(apt);
    });
    const rest = pts.filter((pt) => !preferred.includes(pt) && !rtx.includes(pt));
    lines[section.start] = [...header.slice(0, 3), ...preferred, ...rtx, ...rest].join(' ');
  });
}

const VIDEO_CODEC_NAMES = new Set(['H264', 'VP8', 'VP9', 'AV1']);

/**
 * `x-google-start-bitrate` nos codecs de vídeo. Vai na resposta do espectador:
 * o encoder do host (Chrome/Electron) lê esse parâmetro da descrição remota.
 */
export function setVideoStartBitrate(sdp: string, kbps: number = VIDEO_START_BITRATE_KBPS): string {
  return edit(sdp, (lines) => {
    const section = findSection(lines, 'video');
    if (!section) return;
    for (const [pt, name] of codecsIn(lines, section)) {
      if (VIDEO_CODEC_NAMES.has(name)) setFmtp(lines, section, pt, { 'x-google-start-bitrate': String(kbps) });
    }
  });
}

/** SDP local do host (oferta). */
export function tuneOfferSdp(sdp: string, codec: VideoCodec): string {
  return preferVideoCodec(tuneOpus(sdp), codec);
}

/** SDP local do espectador (resposta). */
export function tuneAnswerSdp(sdp: string): string {
  return setVideoStartBitrate(tuneOpus(sdp));
}
