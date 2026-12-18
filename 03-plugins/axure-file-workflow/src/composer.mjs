import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readRp } from '../vendor/zee-rp/scripts/rp-read.mjs';
import { readRecords, encodeRecord, replaceRecord } from '../vendor/zee-rp/scripts/rp-records.mjs';
import { parsePayload, encodePayload, field } from '../vendor/zee-rp/scripts/parse-payload.mjs';
import { duplicatePage } from '../vendor/zee-rp/scripts/duplicate-page.mjs';
import { closureOf, cloneInto } from '../vendor/zee-rp/scripts/clone-closure.mjs';
import { setWidgetRichText } from '../vendor/zee-rp/scripts/set-widget-richtext.mjs';
import { addInteractions } from '../vendor/zee-rp/scripts/ix-actions.mjs';
import { decodeIconCatalog, geometrySignature } from './icon-geometry.mjs';

const hash = b => createHash('sha256').update(b).digest('hex');
const str = (strings, text) => {
  let i = strings.indexOf(text); if (i < 0) { i = strings.length; strings.push(text); }
  return { tag: 8, value: i + 1, text };
};

export function loadCatalog(root) {
  const dir = path.join(root, 'catalog');
  if (!fs.existsSync(path.join(dir,'catalog.json')))
    throw new Error('此功能需要另备兼容的 catalog/catalog.json 和模板。检查或修改已有 RP 无需模板。');
  if (fs.realpathSync(dir) !== dir || fs.lstatSync(path.join(dir,'catalog.json')).isSymbolicLink())
    throw new Error('组件目录不能通过链接替换');
  const manifestBytes = fs.readFileSync(path.join(dir, 'catalog.json'));
  const manifest = JSON.parse(manifestBytes), data = {};
  for (const [key, entry] of Object.entries(manifest.files)) {
    if (entry.file !== path.basename(entry.file)) throw new Error('组件目录路径异常');
    const file = path.join(dir, entry.file);
    if (fs.realpathSync(file) !== file) throw new Error('组件模板不能通过链接替换');
    data[key] = fs.readFileSync(file);
    if (hash(data[key]) !== entry.sha256) throw new Error(`组件模板已变化：${key}`);
  }
  return { manifest, sha256: hash(manifestBytes), data, directory: dir };
}

export function makePages(catalog, pages) {
  let file = catalog.data.blank;
  const original = readRp(file);
  if (original.pages.length !== 1 || original.counts.widgets !== 0) throw new Error('空白模板不符合要求');
  const names = pages.map(p => p.name.toLowerCase());
  if (new Set(names).size !== names.length) throw new Error('页面名称重复');
  const rec = readRecords(file).find(r => r.className === 'Axure:DesignDocument');
  const graph = parsePayload(rec), strings = [...rec.strings];
  for (const o of graph.objects.values()) if (o.className === 'Axure:PackageInfo' && field(o.body, 'package-name')?.text === original.pages[0].name) {
    Object.assign(field(o.body, 'package-name'), str(strings, pages[0].name));
  }
  file = replaceRecord(file, rec, encodeRecord(rec, strings, encodePayload(graph.roots)));
  for (const p of pages.slice(1)) file = duplicatePage(file, pages[0].name, p.name).file;
  return file;
}

export function appendComponents(file, catalog, groups, readAsset) {
  const base = readRecords(catalog.data.components).find(r => r.index === 4), baseGraph = parsePayload(base);
  const imageRecord = readRecords(catalog.data.images).find(r => r.index === 32), imageGraph = parsePayload(imageRecord);
  const imageId = [...imageGraph.objects.values()].find(o => o.className.endsWith(':ImageBox')).id;
  const icons = decodeIconCatalog(catalog.data.icons);
  const propTemplates = new Map();
  for (const o of baseGraph.objects.values()) if (o.className === 'Axure:Style') for (const p of field(o.body, 'PropList').items) {
    if (!propTemplates.has(field(p, 'DOAName').value)) propTemplates.set(field(p, 'DOAName').value, p);
  }
  const all = [], assetReceipts = [];
  if (groups.reduce((n, p) => n + p.components.length, 0) > 250) throw new Error('每批最多 250 个元件');
  const pageNames = new Set();
  for (const group of groups) {
    if (pageNames.has(group.page)) throw new Error('同一页面不能在批次中重复');
    pageNames.add(group.page);
    const pages = readRp(file).pages.filter(p => p.name === group.page);
    if (pages.length !== 1) throw new Error(`页面不唯一或不存在：${group.page}`);
    const names = new Set(pages[0].widgets.map(w => w.name));
    const rec = readRecords(file).find(r => r.index === pages[0].record), graph = parsePayload(rec), strings = [...rec.strings];
    const page = [...graph.objects.values()].find(o => o.className === 'Axure:Page');
    const diagram = graph.objects.get(field(page.body, 'diagram').value);
    const copy = n => {
      const v = { ...n };
      if (n.tag === 8) Object.assign(v, str(strings, n.text));
      if (n.entries) v.entries = n.entries.map(([k, x]) => [copy(k), copy(x)]);
      if (n.items) v.items = n.items.map(copy);
      return v;
    };
    for (const s of group.components) {
      if (names.has(s.name)) throw new Error(`元件名称重复：${group.page}/${s.name}`);
      names.add(s.name);
      if (s.kind === 'text' && s.text === undefined) throw new Error('文字元件需要 text');
      if (s.kind !== 'text' && s.text !== undefined) throw new Error('只有文字元件允许 text');
      if (s.kind === 'icon' && !Object.hasOwn(icons, s.icon ?? '')) throw new Error('图标不在验证目录中');
      if (s.kind !== 'icon' && s.icon !== undefined) throw new Error('icon 参数只用于图标');
      if (s.kind !== 'image' && (s.asset !== undefined || s.assetSha256 !== undefined)) throw new Error('asset 参数只用于图片');
      const sr = s.kind === 'image' ? imageRecord : base, sg = s.kind === 'image' ? imageGraph : baseGraph;
      const rootId = s.kind === 'image' ? imageId : s.kind === 'text' ? 14 : s.radius ? 16 : 13;
      const cloned = cloneInto({ srcGraph: sg, srcStrings: sr.strings, dstGraph: graph, dstStrings: strings,
        closure: closureOf(sg, rootId), rootOldId: rootId });
      const widget = graph.objects.get(cloned.rootNewId);
      Object.assign(field(field(widget.body, 'name-block'), 'text'), str(strings, s.name));
      field(field(field(widget.body, 'name-block'), 'property-dictionary'), 'parent-diagram-id').value = diagram.id;
      field(widget.body, 'IsContained').value = false;
      if (s.kind === 'icon') {
        // Copy geometry only into the verified native rectangle shell, never its library style/reference graph.
        const icon = icons[s.icon];
        Object.assign(field(widget.body, 'ControlPoints'), copy(icon.controlPoints));
        Object.assign(field(widget.body, 'Shape'), copy(icon.shape));
      }
      const style = graph.objects.get(field(widget.body, 'MyStyle').value), list = field(style.body, 'PropList').items;
      const prop = (code, edit) => {
        let p = list.find(x => field(x, 'DOAName').value === code);
        if (!p) {
          if (!propTemplates.has(code)) throw new Error(`模板缺少属性：${code}`);
          p = copy(propTemplates.get(code)); list.push(p);
        }
        edit(field(p, 'Value'));
      };
      prop(3221225573, v => { field(v, 'X').value = s.x; field(v, 'Y').value = s.y; });
      prop(3221225577, v => { field(v, 'Width').value = s.width; field(v, 'Height').value = s.height; });
      prop(3221225543, v => { v.value = s.radius ?? 0; });
      for (const code of [3221225483, 3221225484, 3221225485, 3221225486, 3221225487]) prop(code, v => { v.value = 0; });
      if (s.kind === 'image') {
        const asset = readAsset(s.asset, s.assetSha256); assetReceipts.push({ file: asset.path, sha256: asset.sha256, ...asset.info });
        const value = { tag: 1, entries: [[str(strings, 'Stream'), { tag: 4, value: asset.bytes.toString('base64') }],
          [str(strings, 'Extension'), str(strings, '.png')], [str(strings, 'Hash'), str(strings, createHash('md5').update(asset.bytes).digest('base64'))]] };
        const p = list.find(p => field(p, 'DOAName').value === 3221225499);
        if (p) Object.assign(field(p, 'Value'), value);
        else list.push({ tag: 1, entries: [[str(strings, 'DOAName'), { tag: 5, value: 3221225499 }], [str(strings, 'Value'), value]] });
        field(widget.body, 'fit-to-image').value = false;
      } else {
        const fill = s.fill ?? (s.kind === 'text' ? null : '#333333');
        prop(3221225479, v => { field(v, 'fill-color').value = fill ? parseInt('ff' + fill.slice(1), 16) : 0x00ffffff; });
        if (s.kind === 'text') {
          prop(3221225473, v => Object.assign(v, str(strings, s.fontFamily ?? 'Microsoft YaHei')));
          prop(3221225474, v => { v.value = s.fontSize ?? 16; });
          prop(3221225478, v => { field(v, 'fill-color').value = parseInt('ff' + (s.color ?? '#222222').slice(1), 16); });
          prop(3221226473, v => { v.value = s.bold ? 700 : 400; });
          prop(3221225481, v => { v.value = s.align === 'center' ? 1 : 0; });
          prop(3221225482, v => { v.value = s.verticalAlign === 'middle' ? 1 : 0; });
        }
      }
      field(diagram.body, 'diagram-objects').items.push({ tag: 3, value: widget.id });
      graph.roots.splice(graph.roots.length - 1, 0, ...cloned.created);
      all.push({ ...s, page: group.page });
    }
    file = replaceRecord(file, rec, encodeRecord(rec, strings, encodePayload(graph.roots)));
  }
  for (const s of all.filter(s => s.kind === 'text')) file = setWidgetRichText(file, { page: s.page, widget: s.name,
    paragraphs: s.text.split('\n').map(text => ({ align: s.align ?? 'left', runs: [{ text, style: {
      fontFamily: s.fontFamily ?? 'Microsoft YaHei', size: s.fontSize ?? 16, color: s.color ?? '#222222', bold: s.bold ?? false } }] })) }).file;
  // Check the encoded result, not merely the in-memory nodes, before any file is committed.
  for (const group of groups) {
    const page = readRp(file).pages.find(p => p.name === group.page);
    const graph = parsePayload(readRecords(file).find(r => r.index === page.record));
    for (const s of group.components.filter(s => s.kind === 'icon')) {
      const widget = [...graph.objects.values()].find(o => o.className.startsWith('Axure:DiagramObject:') && field(field(o.body, 'name-block') ?? {}, 'text')?.text === s.name);
      if (!widget || geometrySignature(field(widget.body, 'ControlPoints')) !== geometrySignature(icons[s.icon].controlPoints)
        || field(widget.body, 'Shape')?.value !== icons[s.icon].shape.value) throw new Error(`图标编码后路径不一致：${s.name}`);
    }
  }
  return { file, components: all, assets: assetReceipts };
}

export function applyNavigation(file, links) {
  const seen = new Set();
  for (const link of links) {
    const key = JSON.stringify([link.page, link.widget]);
    if (seen.has(key)) throw new Error('同一元件不能重复设置跳转');
    seen.add(key);
    const doc = readRp(file), pages = doc.pages.filter(p => p.name === link.page);
    if (doc.pages.filter(p => p.name === link.destination).length !== 1) throw new Error(`跳转目标不存在或不唯一：${link.destination}`);
    const matches = pages.length === 1 ? pages[0].widgets.filter(w => w.name === link.widget) : [];
    if (matches.length !== 1) throw new Error('跳转元件不存在或不唯一');
    if (matches[0].interactions?.some(i => i.event === 'OnClick')) throw new Error('元件已有点击交互；本工具不覆盖原交互');
    file = addInteractions(file, { page: link.page, widget: link.widget }, [{ event: 'OnClick',
      actions: [{ type: 'link', page: link.destination, window: 'current' }] }]).file;
  }
  return file;
}

// The legacy library helper mounts the widget in the diagram list but leaves
// its name-block parent pointing at the source diagram. Repair only that new
// widget before the common compatibility gate (never change existing objects).
export function reparentClonedWidget(file, pageName, widgetName) {
  const page = readRp(file).pages.find(p => p.name === pageName);
  const rec = readRecords(file).find(r => r.index === page.record), graph = parsePayload(rec);
  const po = [...graph.objects.values()].find(o => o.className === 'Axure:Page');
  const diagram = graph.objects.get(field(po.body, 'diagram').value);
  const widgets = [...graph.objects.values()].filter(o => o.className.startsWith('Axure:DiagramObject:')
    && field(field(o.body, 'name-block') ?? {}, 'text')?.text === widgetName);
  if (widgets.length !== 1 || !field(diagram.body, 'diagram-objects').items.some(n => n.value === widgets[0].id)) throw new Error('新增库元件挂载不唯一');
  const parent = field(field(field(widgets[0].body, 'name-block'), 'property-dictionary'), 'parent-diagram-id');
  if (!parent) throw new Error('新增库元件缺少所属页面字段');
  parent.value = diagram.id;
  return replaceRecord(file, rec, encodeRecord(rec, rec.strings, encodePayload(graph.roots)));
}
