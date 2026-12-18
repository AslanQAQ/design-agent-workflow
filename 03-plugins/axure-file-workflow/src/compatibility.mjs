import { createHash } from 'node:crypto';
import { readRecords } from '../vendor/zee-rp/scripts/rp-records.mjs';
import { parsePayload, field } from '../vendor/zee-rp/scripts/parse-payload.mjs';
import { knownLossyIcon } from './icon-geometry.mjs';

// A conservative profile derived from this machine's native-saved RP 11.0.0.4131
// samples. This is not the Axure format specification or a native render test.
export function pngInfo(bytes) {
  if (bytes.length < 45 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw new Error('图片必须是完整 PNG');
  let offset = 8, width, height, idat = false, ended = false;
  while (offset + 12 <= bytes.length) {
    const n = bytes.readUInt32BE(offset), end = offset + 12 + n;
    if (end > bytes.length) throw new Error('PNG 数据块不完整');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    let crc = 0xffffffff;
    for (const b of bytes.subarray(offset + 4, end - 4)) {
      crc ^= b;
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    if (((crc ^ 0xffffffff) >>> 0) !== bytes.readUInt32BE(end - 4)) throw new Error('PNG 校验码不一致');
    if (offset === 8) {
      if (type !== 'IHDR' || n !== 13) throw new Error('PNG 缺少尺寸头');
      width = bytes.readUInt32BE(offset + 8); height = bytes.readUInt32BE(offset + 12);
      if (!width || !height || width > 12000 || height > 12000 || width * height > 40000000) throw new Error('PNG 尺寸超过本工具范围');
    }
    if (type === 'IDAT') idat = true;
    offset = end;
    if (type === 'IEND') { if (n !== 0) throw new Error('PNG 结束块异常'); ended = true; break; }
  }
  if (!ended || !idat || offset !== bytes.length) throw new Error('PNG 缺失数据或包含尾随内容');
  return { format: 'PNG', width, height, bytes: bytes.length, validation: 'signature, dimensions, chunks and CRC; no visual rendering' };
}

export function checkCompatibility(bytes) {
  const issues = [], unsupported = new Set();
  let vectors = 0, images = 0, links = 0;
  const records = readRecords(bytes);
  const pageGuids = new Set();
  const graphs = [];
  for (const r of records.filter(r => r.className === 'Axure:Page')) {
    const g = parsePayload(r), guids = g.roots.find(n => n.tag === 30)?.values ?? [];
    const packageId = g.roots.find(n => n.tag === 18)?.value;
    if (packageId) pageGuids.add(guids[packageId - 1]);
    graphs.push({ r, g, guids });
  }
  const fail = (r, o, code, message) => issues.push({ record: r.index, id: o.id,
    widget: field(field(o.body, 'name-block') ?? {}, 'text')?.text ?? null, code, message });
  for (const { r, g, guids } of graphs) for (const o of g.objects.values()) {
    if (o.className.startsWith('Axure:DiagramObject:')) {
      const kind = o.className.split(':').at(-1);
      if (!['VectorShape', 'ImageBox'].includes(kind)) { unsupported.add(kind); continue; }
      kind === 'VectorShape' ? vectors++ : images++;
      for (const name of ['IsContained', 'IsLocked', 'Disabled', 'Selected', 'Error', 'VisibleFromSettings', 'AutoFitHeight', 'AutoFitWidth']) {
        if (field(o.body, name)?.tag !== 25) fail(r, o, 'RP11_REQUIRED_FIELD', `缺少兼容模板布尔字段 ${name}；不能按已验证的 RP11 模板放行`);
      }
      const styleRef = field(o.body, 'MyStyle');
      const style = styleRef?.tag === 3 ? g.objects.get(styleRef.value) : null;
      if (style?.className !== 'Axure:Style') { fail(r, o, 'STYLE_REFERENCE', '元件样式不能解析为 Axure:Style'); continue; }
      const props = field(style.body, 'PropList')?.items ?? [];
      const prop = id => field(props.find(p => field(p, 'DOAName')?.value === id) ?? {}, 'Value');
      for (const [code, keys] of [[3221225573, ['X', 'Y']], [3221225577, ['Width', 'Height']]]) {
        for (const key of keys) {
          const value = field(prop(code) ?? {}, key)?.value;
          if (!Number.isFinite(value) || (code === 3221225577 && value <= 0)) fail(r, o, 'GEOMETRY', `位置尺寸属性无效：${key}`);
        }
      }
      if (field(o.body, 'IsContained')?.value === false) {
        const parent = field(field(field(o.body, 'name-block') ?? {}, 'property-dictionary') ?? {}, 'parent-diagram-id');
        const diagram = g.objects.get(parent?.value);
        if (diagram?.className !== 'Axure:Diagram' || !field(diagram.body, 'diagram-objects')?.items?.some(n => n.value === o.id)) {
          fail(r, o, 'PARENT_DIAGRAM', '顶层元件的所属页面与挂载列表不一致');
        }
      }
      if (kind === 'VectorShape' && (field(o.body, 'ControlPoints')?.tag !== 2 || field(o.body, 'Shape')?.tag !== 5)) fail(r, o, 'VECTOR_GEOMETRY', '矢量图形缺少兼容的路径或形状字段');
      if (kind === 'VectorShape') {
        const lossy = knownLossyIcon(field(o.body, 'ControlPoints'));
        if (lossy) fail(r, o, 'ICON_NAN_LOSS', `检测到已知曲线数据丢失图标 ${lossy}；必须从修复后的组件目录重建`);
      }
      if (kind === 'ImageBox') {
        const value = prop(3221225499), stream = field(value ?? {}, 'Stream');
        if (!stream) { fail(r, o, 'IMAGE_RESOURCE', '图片元件没有内嵌资源'); continue; }
        if (field(value, 'Extension')?.text?.toLowerCase() !== '.png') { unsupported.add('non-PNG image'); continue; }
        try {
          const image = Buffer.from(stream.value, 'base64');
          pngInfo(image);
          if (createHash('md5').update(image).digest('base64') !== field(value, 'Hash')?.text) throw new Error('图片资源哈希不一致');
        } catch (e) { fail(r, o, 'IMAGE_RESOURCE', e.message); }
      }
    }
    if (o.className === 'Axure:InteractionLinkWindowAction') {
      links++;
      const target = g.objects.get(field(o.body, 'target')?.value);
      // The exact target layout is checked below only for internal page links.
      if (!target) { fail(r, o, 'LINK_TARGET', '跳转目标对象不存在'); continue; }
      const type = field(target.body, 'target-type')?.value;
      if (type !== 1) { unsupported.add('non-page navigation'); continue; }
      const page = field(target.body, 'target-page-id');
      const targetGuid = page?.values ? guids[page.values[1] - 1] : guids[page?.value - 1];
      if (!pageGuids.has(targetGuid)) fail(r, o, 'LINK_TARGET', '内部跳转目标页面不存在');
    }
  }
  return { profile: 'rp11-4131-local-v1', passed: issues.length === 0, issues,
    checked: { vectors, images, links }, unsupported: [...unsupported],
    nativeAcceptance: 'not-verified', limitation: '保守模板兼容检查；不证明 Axure 可打开、显示正确或所有元件兼容' };
}
