// Ajustes de SDP.

import { AUDIO_BITRATE } from './config';

/**
 * Liga Opus estéreo em alta qualidade: `stereo=1; sprop-stereo=1; maxaveragebitrate`.
 * Precisa ser aplicado nos dois lados (oferta do host e resposta do espectador),
 * porque o encoder do host só manda estéreo se a resposta pedir `stereo=1`.
 */
export function tuneOpus(sdp: string, bitrate: number = AUDIO_BITRATE): string {
  const rtpmap = /a=rtpmap:(\d+) opus\/48000\/2[^\r\n]*/i.exec(sdp);
  if (!rtpmap) return sdp;
  const pt = rtpmap[1];
  const wanted: Record<string, string> = {
    stereo: '1',
    'sprop-stereo': '1',
    maxaveragebitrate: String(bitrate),
  };

  const fmtpRe = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
  const fmtp = fmtpRe.exec(sdp);
  if (!fmtp) {
    return sdp.replace(rtpmap[0], `${rtpmap[0]}\r\na=fmtp:${pt} ${serialize(wanted)}`);
  }

  const params: Record<string, string> = {};
  for (const part of (fmtp[1] ?? '').split(';')) {
    const [key, value] = part.split('=');
    if (key?.trim()) params[key.trim()] = (value ?? '').trim();
  }
  Object.assign(params, wanted);
  return sdp.replace(fmtpRe, `a=fmtp:${pt} ${serialize(params)}`);
}

function serialize(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${v}`)
    .join(';');
}

/** Transformação aplicada a toda SDP local (passada para o PeerJS como `sdpTransform`). */
export function tuneSdp(sdp: string): string {
  return tuneOpus(sdp);
}
