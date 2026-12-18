import { createHash } from 'node:crypto';

// Exact signatures of the five previously emitted NaN-to-zero corruptions.
// Do not treat arbitrary valid zeros or all NaN control handles as errors.
const lossyIcons = new Map(Object.entries({
  feb6e63fc6cbdba15ebda205de83e14cf88f9a4c7ac6e049739ab95cb895b3e4: 'search',
  '46cf85d498ac2459075a8cd32d157495a976afe63770affb077c2456f0d4e729': 'map_marker',
  '335a516dcdaffe06d0df922c21ec03a931ab5f43b110428d457d622472109da5': 'chevron_down',
  '7b4a106dae20fe3941ee787f3e3ac9ebd96f372c338e7124381470bb88978249': 'file_text',
  '71f35384afcb7342016797fd58276b121e06c00b70d10e0d23135f00f4230189': 'arrow_left',
}));
export const knownLossyIcon = node => node && lossyIcons.get(geometrySignature(node));

// JSON has no NaN. Store it explicitly, with the native double's exact bytes.
// Null is never a coordinate: accepting it would silently turn a missing handle into (0, 0).
export function decodeIconCatalog(bytes) {
  const icons = JSON.parse(bytes);
  function restore(n) {
    if (n.tag === 6) {
      const raw = /^[0-9a-f]{16}$/.test(n.rawNumber ?? '') ? Buffer.from(n.rawNumber, 'hex').readDoubleLE() : undefined;
      if (n.value === 'NaN' && Number.isNaN(raw)) n.value = raw;
      else if (!Number.isFinite(n.value) || (n.rawNumber !== undefined && !Object.is(raw, n.value))) {
        throw new Error('图标浮点数据无效或丢失；请从原生库重新建立组件目录');
      }
    }
    n.items?.forEach(restore);
    n.entries?.forEach(([k, v]) => { restore(k); restore(v); });
  }
  for (const icon of Object.values(icons)) { restore(icon.controlPoints); restore(icon.shape); }
  return icons;
}

// String indices change during cloning, but geometry and double bits must not.
export function geometrySignature(node) {
  function canonical(n) {
    if (n.tag === 8) return ['string', n.text];
    if (n.tag === 6) {
      const bytes = Buffer.alloc(8);
      if (Number.isNaN(n.value) && /^[0-9a-f]{16}$/.test(n.rawNumber ?? '')) Buffer.from(n.rawNumber, 'hex').copy(bytes);
      else bytes.writeDoubleLE(n.value);
      return ['double', bytes.toString('hex')];
    }
    if (n.items) return [n.tag, n.items.map(canonical)];
    if (n.entries) return [n.tag, n.entries.map(([k, v]) => [canonical(k), canonical(v)])];
    return [n.tag, n.value];
  }
  return createHash('sha256').update(JSON.stringify(canonical(node))).digest('hex');
}
