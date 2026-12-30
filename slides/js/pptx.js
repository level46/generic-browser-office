/**
 * PowerPoint (.pptx) without libraries: a .pptx is a ZIP of XML parts, like .docx and .xlsx.
 *
 * writePptx(deck, loadImage, title) writes every slide with its background, text boxes
 * (paragraphs, bullets, bold/italic/underline/strikethrough, colour, highlight, font, size,
 * alignment, links), shapes (rectangle, rounded, ellipse, line, arrow), pictures, rotation
 * and speaker notes – openable in PowerPoint, Keynote and LibreOffice.
 *
 * readPptx(bytes) reads the same back, including positions inherited from layouts and
 * masters, groups and theme colours. Tables, charts, SmartArt, animations and transitions
 * are left out. Pictures come back as data: URLs, which the app turns into files.
 */
import { txt, LOCALE } from '../../shared/lang.js';
import { readZip, writeZip } from '../../tables/js/zip.js';
import { parseXml, kid, kids, escapeXml } from '../../tables/js/xlsx.js';
import { GEOMS, H, PX_PT, THEMES, animSteps, chartColors, colorOf, isLine, uid, widthOf } from './deck.js';
import { clean, deckTheme, textStyle } from './render.js';
import { Workbook } from '../../tables/js/engine/workbook.js';
import { writeXlsx } from '../../tables/js/xlsx.js';

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NSS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
const SLIDE_H_EMU = 6858000;
const CT = 'application/vnd.openxmlformats-officedocument.presentationml';

// ---------------------------------------------------------------- colours

function hex(css) {
  if (!css) return null;
  const s = css.trim().toLowerCase();
  let m = s.match(/^#([0-9a-f]{6})$/);
  if (m) return m[1].toUpperCase();
  m = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (m) return (m[1] + m[1] + m[2] + m[2] + m[3] + m[3]).toUpperCase();
  m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (m) return m[4] !== undefined && Number(m[4]) === 0 ? null : [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase();
  return { black: '000000', white: 'FFFFFF', red: 'FF0000', yellow: 'FFFF00', blue: '0000FF', green: '008000' }[s] ?? null;
}
const solid = (h) => `<a:solidFill><a:srgbClr val="${h}"/></a:solidFill>`;
const firstFamily = (css) => css?.split(',')[0].trim().replace(/^["']|["']$/g, '') || null;

// ---------------------------------------------------------------- write

export async function writePptx(deck, loadImage, title = '', loadMedia = null) {
  const theme = deckTheme(deck);
  const W = widthOf(deck);
  const E = SLIDE_H_EMU / H; // EMU per slide unit
  const cx = Math.round(W * E);
  const emu = (v) => Math.round(v * E);
  const media = [];
  const imageCache = new Map();
  const mediaCache = new Map();
  const files = [];
  const slideNames = [];
  const charts = [];
  const extraTypes = []; // [partName, contentType]
  const mediaExts = new Map(); // ext -> content type
  const authors = new Map(); // name -> { id, n }
  let posterBytes = null;

  for (let n = 0; n < deck.slides.length; n++) {
    const slide = deck.slides[n];
    const rels = [
      ['rId1', `${NS_R}/slideLayout`, '../slideLayouts/slideLayout1.xml'],
      ['rId2', `${NS_R}/notesSlide`, `../notesSlides/notesSlide${n + 1}.xml`],
    ];
    const addRel = (type, target, external = false) => {
      const id = `rId${rels.length + 1}`;
      rels.push([id, type, target, external]);
      return id;
    };
    const image = async (src) => {
      if (imageCache.has(src)) {
        const c = imageCache.get(src);
        if (!c.rids.has(n)) c.rids.set(n, addRel(`${NS_R}/image`, `../${c.path}`));
        return c.rids.get(n);
      }
      let data;
      try {
        data = await loadImage(src);
      } catch {
        return null;
      }
      const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' }[data.type] ?? 'png';
      const path = `media/image${media.length + 1}.${ext}`;
      media.push([`ppt/${path}`, data.bytes]);
      const rid = addRel(`${NS_R}/image`, `../${path}`);
      imageCache.set(src, { path, rids: new Map([[n, rid]]) });
      return rid;
    };
    let shapeId = 2;
    const spids = new Map(); // element id -> shape id (for animations)
    let tree = '';

    const shapeXml = async (el) => {
      const id = shapeId++;
      spids.set(el.id, id);
      const rot = el.rot ? ` rot="${Math.round(el.rot * 60000)}"` : '';
      const flip = `${el.flipH ? ' flipH="1"' : ''}${el.flipV ? ' flipV="1"' : ''}`;
      const xfrm = `<a:xfrm${rot}${flip}><a:off x="${emu(el.x)}" y="${emu(el.y)}"/><a:ext cx="${emu(Math.max(el.w, 0))}" cy="${emu(Math.max(el.h, 0))}"/></a:xfrm>`;
      const effects = el.shadow ? '<a:effectLst><a:outerShdw blurRad="152400" dist="76200" dir="5400000" algn="t" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="35000"/></a:srgbClr></a:outerShdw></a:effectLst>' : '';
      const alpha = el.opacity !== undefined && el.opacity < 1 ? Math.round(el.opacity * 100000) : null;
      if (el.type === 'image') {
        const rid = el.src && (await image(el.src));
        if (!rid) return '';
        const c = el.crop;
        const src = c && (c.l || c.t || c.r || c.b) ? `<a:srcRect l="${Math.round(c.l * 100000)}" t="${Math.round(c.t * 100000)}" r="${Math.round(c.r * 100000)}" b="${Math.round(c.b * 100000)}"/>` : '';
        const geom = el.radius === 'circle' ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
          : el.radius ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.min(50000, Math.round((el.radius / Math.min(el.w, el.h)) * 100000))}"/></a:avLst></a:prstGeom>`
          : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
        const ln = el.border?.w ? `<a:ln w="${emu(el.border.w)}">${solid(hex(colorOf(el.border.color, theme)) ?? 'FFFFFF')}</a:ln>` : '';
        return (
          `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${txt('Bild')} ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
          `<p:blipFill><a:blip r:embed="${rid}">${alpha !== null ? `<a:alphaModFix amt="${alpha}"/>` : ''}</a:blip>${src}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
          `<p:spPr>${xfrm}${geom}${ln}${effects}</p:spPr></p:pic>`
        );
      }
      if (el.type === 'media') {
        const loaded = loadMedia && el.src ? await loadMedia(el.src).catch(() => null) : null;
        if (!loaded) return '';
        let path = mediaCache.get(el.src);
        if (!path) {
          path = `media/media${mediaCache.size + 1}.${loaded.ext}`;
          media.push([`ppt/${path}`, loaded.bytes]);
          mediaCache.set(el.src, path);
          mediaExts.set(loaded.ext, loaded.type);
        }
        posterBytes ??= await posterPng();
        const posterPath = 'media/poster.png';
        if (!media.some(([p]) => p === `ppt/${posterPath}`)) media.push([`ppt/${posterPath}`, posterBytes]);
        const audio = el.media === 'audio';
        const link = addRel(`${NS_R}/${audio ? 'audio' : 'video'}`, `../${path}`);
        const embed = addRel('http://schemas.microsoft.com/office/2007/relationships/media', `../${path}`);
        const poster = addRel(`${NS_R}/image`, `../${posterPath}`);
        return (
          `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${audio ? txt('Ton') : 'Video'} ${id}"><a:hlinkClick r:id="" action="ppaction://media"/></p:cNvPr><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr>` +
          `<p:nvPr><a:${audio ? 'audioFile' : 'videoFile'} r:link="${link}"/><p:extLst><p:ext uri="{DAA4B4D4-6D71-4841-9C94-3DE84700E5FA}"><p14:media xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" r:embed="${embed}"/></p:ext></p:extLst></p:nvPr></p:nvPicPr>` +
          `<p:blipFill><a:blip r:embed="${poster}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`
        );
      }
      if (el.type === 'table') return tableXml(el, id, theme, emu, addRel);
      if (el.type === 'chart') {
        const cn = charts.length + 1;
        charts.push([chartXml(el, theme), await chartWorkbook(el.chart)]);
        const rid = addRel(`${NS_R}/chart`, `../charts/chart${cn}.xml`);
        return (
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${txt('Diagramm')} ${id}"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
          `<p:xfrm><a:off x="${emu(el.x)}" y="${emu(el.y)}"/><a:ext cx="${emu(el.w)}" cy="${emu(el.h)}"/></p:xfrm>` +
          `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></p:graphicFrame>`
        );
      }
      if (isLine(el)) {
        const color = hex(colorOf(el.stroke ?? 'accent', theme) ?? theme.text) ?? '000000';
        return (
          `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="${txt('Linie')} ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>` +
          `<p:spPr>${xfrm}<a:prstGeom prst="line"><a:avLst/></a:prstGeom><a:ln w="${emu(el.strokeW ?? 4)}">${solid(color)}${el.geom === 'arrow' ? '<a:tailEnd type="triangle" w="med" len="med"/>' : ''}</a:ln>${effects}</p:spPr></p:cxnSp>`
        );
      }
      // Text boxes and shapes (which may hold text).
      const shape = el.type === 'shape';
      const g = GEOMS[el.geom] ?? GEOMS.rect;
      let geom = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
      if (shape && g.prst) {
        const adj = (el.geom === 'rect' || el.geom === 'roundRect') && el.radius !== undefined ? Math.min(50000, Math.round((el.radius / Math.max(1, Math.min(el.w, el.h))) * 100000)) : null;
        const prst = adj !== null && el.geom === 'rect' && adj > 0 ? 'roundRect' : g.prst;
        geom = `<a:prstGeom prst="${prst}"><a:avLst>${adj !== null && prst === 'roundRect' ? `<a:gd name="adj" fmla="val ${adj}"/>` : ''}</a:avLst></a:prstGeom>`;
      } else if (shape && g.path) geom = custGeom(g.path, emu(el.w), emu(el.h));
      const fillCss = shape ? colorOf(el.fill ?? 'accent', theme) : null;
      const fill = shape ? fillXml(fillCss, alpha) : '';
      const stroke = shape ? hex(colorOf(el.stroke ?? 'none', theme)) : null;
      const st = textStyle(el, theme);
      const anchor = { top: 't', middle: 'ctr', bottom: 'b' }[st.valign] ?? 't';
      const paras = paragraphs(el, st, theme, addRel);
      return (
        `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${shape ? escapeXml(g.label) : 'Text'} ${id}"/><p:cNvSpPr${shape ? '' : ' txBox="1"'}/><p:nvPr/></p:nvSpPr>` +
        `<p:spPr>${xfrm}${geom}${fill || '<a:noFill/>'}` +
        `${stroke && el.strokeW !== 0 ? `<a:ln w="${emu(el.strokeW ?? 4)}">${solid(stroke)}</a:ln>` : '<a:ln><a:noFill/></a:ln>'}${effects}</p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}" rtlCol="0"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`
      );
    };

    // Groups: neighbouring elements of one group become a PowerPoint group.
    const els = slide.els;
    for (let i = 0; i < els.length; i++) {
      const g = els[i].group;
      if (!g) {
        tree += await shapeXml(els[i]);
        continue;
      }
      const run = [];
      while (i < els.length && els[i].group === g) run.push(els[i++]);
      i--;
      if (run.length < 2) {
        tree += await shapeXml(run[0]);
        continue;
      }
      const gid = shapeId++;
      const x = Math.min(...run.map((e) => e.x));
      const y = Math.min(...run.map((e) => e.y));
      const w = Math.max(...run.map((e) => e.x + e.w)) - x;
      const h = Math.max(...run.map((e) => e.y + e.h)) - y;
      const box = `<a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(w)}" cy="${emu(h)}"/>`;
      let inner = '';
      for (const e of run) inner += await shapeXml(e);
      tree += `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${gid}" name="${txt('Gruppe')} ${gid}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${box}<a:chOff x="${emu(x)}" y="${emu(y)}"/><a:chExt cx="${emu(w)}" cy="${emu(h)}"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`;
    }

    // Folienmaster: footer, number, date and logo as shapes on the slide.
    const m = deck.master;
    if (m && !(m.skipFirst && n === 0)) {
      const sz = Math.round(22 * PX_PT * 100);
      const color = hex(theme.text) ?? '000000';
      const font = escapeXml(theme.pptFont ?? 'Arial');
      const box = (x, w, algn, runs, name) => {
        const id = shapeId++;
        return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(H - 70)}"/><a:ext cx="${emu(w)}" cy="${emu(44)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
          `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="b"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${algn}"><a:buNone/></a:pPr>${runs}</a:p></p:txBody></p:sp>`;
      };
      const rpr = `<a:rPr lang="${LOCALE}" sz="${sz}" dirty="0">${solid(color)}<a:latin typeface="${font}"/></a:rPr>`;
      if (m.date) tree += box(50, 400, 'l', `<a:r>${rpr}<a:t>${escapeXml(new Date().toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' }))}</a:t></a:r>`, txt('Datum'));
      if (m.footer) tree += box(W * 0.25, W * 0.5, 'ctr', `<a:r>${rpr}<a:t>${escapeXml(m.footer)}</a:t></a:r>`, txt('Fußzeile'));
      if (m.num) tree += box(W - 250, 200, 'r', `<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum">${rpr}<a:t>${n + 1}</a:t></a:fld>`, txt('Foliennummer'));
      if (m.logo?.src) {
        const rid = await image(m.logo.src);
        if (rid) {
          const id = shapeId++;
          const s = m.logo.size;
          const lx = m.logo.corner.endsWith('l') ? 40 : W - 40 - s;
          const ly = m.logo.corner.startsWith('t') ? 30 : H - 30 - s;
          tree += `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Logo ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${emu(lx)}" y="${emu(ly)}"/><a:ext cx="${emu(s)}" cy="${emu(s)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
        }
      }
    }

    // Comments (PowerPoint's classic comments: one per comment and reply).
    const comments = slide.comments ?? [];
    if (comments.length) {
      let idx = 0;
      const cm = [];
      const authorOf = (by) => {
        const name = by || txt('Unbekannt');
        if (!authors.has(name)) authors.set(name, { id: authors.size, n: 0 });
        const a = authors.get(name);
        a.n++;
        return a;
      };
      for (const c of comments) {
        for (const [by, at, text] of [[c.by, c.at, c.text], ...c.replies.map((r) => [r.by, r.at, r.text])]) {
          const a = authorOf(by);
          const dt = at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toISOString().replace(/\.\d+Z$/, '') : new Date().toISOString().replace(/\.\d+Z$/, '');
          cm.push(`<p:cm authorId="${a.id}" dt="${dt}" idx="${a.n}"><p:pos x="${10 + idx * 10}" y="10"/><p:text>${escapeXml(text)}</p:text></p:cm>`);
          idx++;
        }
      }
      addRel(`${NS_R}/comments`, `../comments/comment${n + 1}.xml`);
      files.push([`ppt/comments/comment${n + 1}.xml`, HEAD + `<p:cmLst ${NSS}>${cm.join('')}</p:cmLst>`]);
      extraTypes.push([`/ppt/comments/comment${n + 1}.xml`, `${CT}.comments+xml`]);
    }

    const bg = hex(slide.bg ?? theme.bg) ?? 'FFFFFF';
    const spd = slide.trans ? (slide.trans.dur <= 400 ? 'fast' : slide.trans.dur >= 900 ? 'slow' : 'med') : null;
    const auto = slide.auto ?? deck.auto?.sec;
    const transEl = { fade: '<p:fade/>', push: '<p:push dir="l"/>', wipe: '<p:wipe dir="r"/>', zoom: '<p:zoom/>', cover: '<p:cover dir="l"/>' }[slide.trans?.type] ?? '';
    const transition = slide.trans || auto ? `<p:transition${spd ? ` spd="${spd}"` : ''}${auto ? ` advTm="${Math.round(auto * 1000)}"` : ''}>${transEl}</p:transition>` : '';
    files.push([
      `ppt/slides/slide${n + 1}.xml`,
      HEAD +
        `<p:sld ${NSS}${slide.hidden ? ' show="0"' : ''}><p:cSld><p:bg><p:bgPr>${solid(bg)}<a:effectLst/></p:bgPr></p:bg><p:spTree>` +
        '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
        `${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${transition}${timingXml(slide, spids)}</p:sld>`,
    ]);
    files.push([`ppt/slides/_rels/slide${n + 1}.xml.rels`, relsXml(rels)]);
    files.push([`ppt/notesSlides/notesSlide${n + 1}.xml`, notesXml(slide.notes ?? '')]);
    files.push([
      `ppt/notesSlides/_rels/notesSlide${n + 1}.xml.rels`,
      relsXml([
        ['rId1', `${NS_R}/notesMaster`, '../notesMasters/notesMaster1.xml'],
        ['rId2', `${NS_R}/slide`, `../slides/slide${n + 1}.xml`],
      ]),
    ]);
    slideNames.push(`slide${n + 1}.xml`);
  }

  charts.forEach(([xml, xlsx], i) => {
    files.push([`ppt/charts/chart${i + 1}.xml`, xml]);
    extraTypes.push([`/ppt/charts/chart${i + 1}.xml`, 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml']);
    // The chart's data as its own Excel sheet, so PowerPoint can edit it.
    files.push([`ppt/embeddings/Diagramm${i + 1}.xlsx`, xlsx]);
    files.push([`ppt/charts/_rels/chart${i + 1}.xml.rels`, relsXml([['rId1', `${NS_R}/package`, `../embeddings/Diagramm${i + 1}.xlsx`]])]);
  });
  if (charts.length) mediaExts.set('xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');

  const presRels = [
    ['rId1', `${NS_R}/slideMaster`, 'slideMasters/slideMaster1.xml'],
    ['rId2', `${NS_R}/notesMaster`, 'notesMasters/notesMaster1.xml'],
    ['rId3', `${NS_R}/theme`, 'theme/theme1.xml'],
    ['rId4', `${NS_R}/presProps`, 'presProps.xml'],
    ['rId5', `${NS_R}/viewProps`, 'viewProps.xml'],
    ['rId6', `${NS_R}/tableStyles`, 'tableStyles.xml'],
    ...(authors.size ? [['rId7', `${NS_R}/commentAuthors`, 'commentAuthors.xml']] : []),
    ...slideNames.map((s, i) => [`rId${10 + i}`, `${NS_R}/slide`, `slides/${s}`]),
  ];
  if (authors.size) {
    files.push(['ppt/commentAuthors.xml', HEAD + `<p:cmAuthorLst ${NSS}>${[...authors].map(([name, a]) => `<p:cmAuthor id="${a.id}" name="${escapeXml(name)}" initials="${escapeXml(name.charAt(0))}" lastIdx="${a.n}" clrIdx="${a.id % 8}"/>`).join('')}</p:cmAuthorLst>`]);
    extraTypes.push(['/ppt/commentAuthors.xml', `${CT}.commentAuthors+xml`]);
  }
  const presentation =
    HEAD +
    `<p:presentation ${NSS} saveSubsetFonts="1">` +
    '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
    '<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>' +
    `<p:sldIdLst>${slideNames.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${10 + i}"/>`).join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${cx}" cy="${SLIDE_H_EMU}"${deck.ratio === '4:3' ? ' type="screen4x3"' : ''}/><p:notesSz cx="6858000" cy="9144000"/>` +
    '</p:presentation>';

  const exts = new Set(media.map(([p]) => p.split('.').pop()).filter((e) => !mediaExts.has(e)));
  const types =
    HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    [...exts].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('') +
    [...mediaExts].map(([e, t]) => `<Default Extension="${e}" ContentType="${t}"/>`).join('') +
    `<Override PartName="/ppt/presentation.xml" ContentType="${CT}.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${CT}.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${CT}.slideLayout+xml"/>` +
    `<Override PartName="/ppt/notesMasters/notesMaster1.xml" ContentType="${CT}.notesMaster+xml"/>` +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    '<Override PartName="/ppt/theme/theme2.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    `<Override PartName="/ppt/presProps.xml" ContentType="${CT}.presProps+xml"/>` +
    `<Override PartName="/ppt/viewProps.xml" ContentType="${CT}.viewProps+xml"/>` +
    `<Override PartName="/ppt/tableStyles.xml" ContentType="${CT}.tableStyles+xml"/>` +
    slideNames.map((s, i) => `<Override PartName="/ppt/slides/${s}" ContentType="${CT}.slide+xml"/><Override PartName="/ppt/notesSlides/notesSlide${i + 1}.xml" ContentType="${CT}.notesSlide+xml"/>`).join('') +
    extraTypes.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join('') +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '</Types>';
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const emptyTree = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>';
  const clrMap = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
  const showPr = deck.auto?.loop ? '<p:showPr loop="1" useTimings="1"/>' : '';

  return writeZip([
    ['[Content_Types].xml', types],
    ['_rels/.rels', relsXml([['rId1', `${NS_R}/officeDocument`, 'ppt/presentation.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml']])],
    ['docProps/core.xml', HEAD + `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`],
    ['ppt/presentation.xml', presentation],
    ['ppt/_rels/presentation.xml.rels', relsXml(presRels)],
    ['ppt/presProps.xml', HEAD + `<p:presentationPr ${NSS}>${showPr}</p:presentationPr>`],
    ['ppt/viewProps.xml', HEAD + `<p:viewPr ${NSS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="72008" cy="72008"/></p:viewPr>`],
    ['ppt/tableStyles.xml', HEAD + `<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`],
    ['ppt/slideMasters/slideMaster1.xml', HEAD + `<p:sldMaster ${NSS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${emptyTree}</p:cSld>${clrMap}<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([['rId1', `${NS_R}/slideLayout`, '../slideLayouts/slideLayout1.xml'], ['rId2', `${NS_R}/theme`, '../theme/theme1.xml']])],
    ['ppt/slideLayouts/slideLayout1.xml', HEAD + `<p:sldLayout ${NSS} type="blank" preserve="1"><p:cSld name="${txt('Leer')}">${emptyTree}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`],
    ['ppt/slideLayouts/_rels/slideLayout1.xml.rels', relsXml([['rId1', `${NS_R}/slideMaster`, '../slideMasters/slideMaster1.xml']])],
    ['ppt/notesMasters/notesMaster1.xml', HEAD + `<p:notesMaster ${NSS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
      '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Folienbild"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="381000" y="685800"/><a:ext cx="6096000" cy="3429000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp>' +
      `<p:sp><p:nvSpPr><p:cNvPr id="3" name="${txt('Notizen')}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="${LOCALE}"/></a:p></p:txBody></p:sp>` +
      `</p:spTree></p:cSld>${clrMap}</p:notesMaster>`],
    ['ppt/notesMasters/_rels/notesMaster1.xml.rels', relsXml([['rId1', `${NS_R}/theme`, '../theme/theme2.xml']])],
    ['ppt/theme/theme1.xml', themeXml(theme)],
    ['ppt/theme/theme2.xml', themeXml(THEMES.klar)],
    ...files,
    ...media,
  ]);
}

/** A solid fill, with transparency from #rrggbbaa or an opacity (1/100000). */
function fillXml(css, alpha) {
  if (!css) return '';
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(css);
  const h = m ? m[1].toUpperCase() : hex(css);
  if (!h) return '';
  const a = m ? Math.round((parseInt(m[2], 16) / 255) * (alpha ?? 100000)) : alpha;
  return `<a:solidFill><a:srgbClr val="${h}">${a !== null && a !== undefined ? `<a:alpha val="${a}"/>` : ''}</a:srgbClr></a:solidFill>`;
}

/** An SVG path in a 100 × 100 box (absolute M, L, H, V, Q, C, Z) as a DrawingML custom shape. */
export function custGeom(path, w, h) {
  const toks = path.match(/[MLHVQCZ]|-?\d*\.?\d+/gi) ?? [];
  let i = 0;
  let cmd = 'M';
  let x = 0;
  let y = 0;
  // In the shape's own EMU (some readers ignore the path's coordinate size).
  const pt = (px, py) => `<a:pt x="${Math.round((px / 100) * w)}" y="${Math.round((py / 100) * h)}"/>`;
  let out = '';
  const n = () => Number(toks[i++]);
  while (i < toks.length) {
    if (/^[A-Z]$/i.test(toks[i])) cmd = toks[i++].toUpperCase();
    if (cmd === 'Z') {
      out += '<a:close/>';
      continue;
    }
    if (cmd === 'M') {
      x = n();
      y = n();
      out += `<a:moveTo>${pt(x, y)}</a:moveTo>`;
      cmd = 'L';
    } else if (cmd === 'L') {
      x = n();
      y = n();
      out += `<a:lnTo>${pt(x, y)}</a:lnTo>`;
    } else if (cmd === 'H') {
      x = n();
      out += `<a:lnTo>${pt(x, y)}</a:lnTo>`;
    } else if (cmd === 'V') {
      y = n();
      out += `<a:lnTo>${pt(x, y)}</a:lnTo>`;
    } else if (cmd === 'Q') {
      const p = [n(), n(), n(), n()];
      out += `<a:quadBezTo>${pt(p[0], p[1])}${pt(p[2], p[3])}</a:quadBezTo>`;
      [x, y] = [p[2], p[3]];
    } else if (cmd === 'C') {
      const p = [n(), n(), n(), n(), n(), n()];
      out += `<a:cubicBezTo>${pt(p[0], p[1])}${pt(p[2], p[3])}${pt(p[4], p[5])}</a:cubicBezTo>`;
      [x, y] = [p[4], p[5]];
    } else i++;
  }
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="${Math.max(1, w)}" h="${Math.max(1, h)}">${out}</a:path></a:pathLst></a:custGeom>`;
}

/** A table as a DrawingML table, in the look of the slide's table style. */
function tableXml(el, id, theme, emu, addRel) {
  const acc = hex(theme.accent) ?? 'D71921';
  const line = theme.dark ? 'FFFFFF' : '000000';
  const lineAlpha = theme.dark ? 28000 : 22000;
  const lnXml = (tag, on) => (on ? `<a:${tag} w="${emu(2)}"><a:solidFill><a:srgbClr val="${line}"><a:alpha val="${lineAlpha}"/></a:srgbClr></a:solidFill></a:${tag}>` : `<a:${tag} w="0"><a:noFill/></a:${tag}>`);
  const totalW = emu(el.w);
  const rowH = emu(el.h / el.rows.length);
  const grid = el.cols.map((c) => `<a:gridCol w="${Math.round(c * totalW)}"/>`).join('');
  const style = el.tstyle ?? 'accent';
  let rows = '';
  el.rows.forEach((row, r) => {
    const head = r === 0 && el.header;
    let cells = '';
    row.forEach((cell) => {
      const textColor = head && style !== 'plain' ? (theme.dark ? '#000000' : '#ffffff') : colorOf(el.color, theme) ?? theme.text;
      const fake = { type: 'text', role: 'body', html: cell.html || '<p><br></p>', size: el.size ?? 30, font: el.font, color: textColor };
      const st = textStyle(fake, theme);
      let paras = paragraphs(fake, st, theme, addRel);
      if (head) paras = paras.replace(/<a:rPr /g, '<a:rPr b="1" ');
      const all = style === 'accent';
      const fill = head && style !== 'plain' ? `<a:solidFill><a:srgbClr val="${acc}"/></a:solidFill>`
        : style === 'stripes' && r % 2 === 1 ? `<a:solidFill><a:srgbClr val="${line}"><a:alpha val="${theme.dark ? 7000 : 5000}"/></a:srgbClr></a:solidFill>`
        : '<a:noFill/>';
      const bottom = head && style === 'plain' ? `<a:lnB w="${emu(4)}"><a:solidFill><a:srgbClr val="${acc}"/></a:solidFill></a:lnB>` : lnXml('lnB', true);
      cells += `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paras}</a:txBody><a:tcPr marL="${emu(10)}" marR="${emu(10)}" marT="${emu(6)}" marB="${emu(6)}" anchor="ctr">${lnXml('lnL', all)}${lnXml('lnR', all)}${lnXml('lnT', all)}${bottom}${fill}</a:tcPr></a:tc>`;
    });
    rows += `<a:tr h="${rowH}">${cells}</a:tr>`;
  });
  return (
    `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="${txt('Tabelle')} ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
    `<p:xfrm><a:off x="${emu(el.x)}" y="${emu(el.y)}"/><a:ext cx="${totalW}" cy="${emu(el.h)}"/></p:xfrm>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="${el.header ? 1 : 0}" bandRow="${style === 'stripes' ? 1 : 0}"/><a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
  );
}

/** A chart part with its data written in (no embedded workbook). */
function chartXml(el, theme) {
  const { kind, labels, series, legend } = el.chart;
  const colors = chartColors(theme).map((c) => hex(c) ?? '257DE0');
  const textColor = hex(theme.text) ?? '000000';
  // References into a (not included) table with the values cached, as PowerPoint writes them.
  const col = (k) => String.fromCharCode(66 + k);
  const last = labels.length + 1;
  const strRef = (f, items) => `<c:strRef><c:f>${f}</c:f><c:strCache><c:ptCount val="${items.length}"/>${items.map((v, i) => `<c:pt idx="${i}"><c:v>${escapeXml(String(v))}</c:v></c:pt>`).join('')}</c:strCache></c:strRef>`;
  const numRef = (f, items) => `<c:numRef><c:f>${f}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${items.length}"/>${items.map((v, i) => `<c:pt idx="${i}"><c:v>${Number(v) || 0}</c:v></c:pt>`).join('')}</c:numCache></c:numRef>`;
  const pie = kind === 'pie' || kind === 'doughnut';
  const ser = (s, k) => {
    const color = colors[k % colors.length];
    const sp = kind === 'line'
      ? `<c:spPr><a:ln w="38100" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="7"/><c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr></c:marker>`
      : pie ? '' : `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
    const dpts = pie ? labels.map((_, i) => `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="${colors[i % colors.length]}"/></a:solidFill><a:ln w="19050"><a:solidFill><a:srgbClr val="${hex(theme.bg) ?? 'FFFFFF'}"/></a:solidFill></a:ln></c:spPr></c:dPt>`).join('') : '';
    return `<c:ser><c:idx val="${k}"/><c:order val="${k}"/><c:tx>${strRef(`${txt('Tabelle1')}!$${col(k)}$1`, [s.name])}</c:tx>${sp}${kind === 'bar' || kind === 'column' ? '<c:invertIfNegative val="0"/>' : ''}${dpts}<c:cat>${strRef(`${txt('Tabelle1')}!$A$2:$A$${last}`, labels)}</c:cat><c:val>${numRef(`${txt('Tabelle1')}!$${col(k)}$2:$${col(k)}$${last}`, s.values)}</c:val>${kind === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  };
  const axes = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const txPr = `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400"><a:solidFill><a:srgbClr val="${textColor}"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="${LOCALE}"/></a:p></c:txPr>`;
  let plot;
  if (kind === 'pie') plot = `<c:pieChart><c:varyColors val="1"/>${ser(series[0], 0)}<c:firstSliceAng val="0"/></c:pieChart>`;
  else if (kind === 'doughnut') plot = `<c:doughnutChart><c:varyColors val="1"/>${ser(series[0], 0)}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`;
  else if (kind === 'line') plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series.map(ser).join('')}<c:marker val="1"/>${axes}</c:lineChart>`;
  else plot = `<c:barChart><c:barDir val="${kind === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series.map(ser).join('')}<c:gapWidth val="60"/>${axes}</c:barChart>`;
  const axXml = pie ? '' :
    `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${kind === 'bar' ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${kind === 'bar' ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${txPr}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
    `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${kind === 'bar' ? 'b' : 'l'}"/><c:majorGridlines><c:spPr><a:ln w="9525"><a:solidFill><a:srgbClr val="${textColor}"><a:alpha val="20000"/></a:srgbClr></a:solidFill></a:ln></c:spPr></c:majorGridlines><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${txPr}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  const showLegend = legend && (pie || series.length > 1);
  return (
    HEAD +
    `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:lang val="${LOCALE}"/><c:roundedCorners val="0"/>` +
    `<c:chart><c:autoTitleDeleted val="1"/><c:plotArea><c:layout/>${plot}${axXml}</c:plotArea>` +
    (showLegend ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${txPr}</c:legend>` : '') +
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>' +
    '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>'
  );
}

/** The chart's numbers as an Excel workbook: categories in column A, a column per series. */
async function chartWorkbook(chart) {
  const wb = new Workbook([txt('Tabelle1')]);
  chart.series.forEach((s, k) => wb.setCell(0, 0, k + 1, { raw: s.name }));
  chart.labels.forEach((l, i) => {
    wb.setCell(0, i + 1, 0, { raw: /^[\d.,\s-]+$/.test(l) ? `'${l}` : l });
    chart.series.forEach((s, k) => wb.setCell(0, i + 1, k + 1, { raw: String(s.values[i] ?? 0) }));
  });
  return new Uint8Array(await writeXlsx(wb));
}

/** Click animations as PowerPoint timing: one click group per step, entrance effects. */
function timingXml(slide, spids) {
  const steps = animSteps(slide);
  if (!steps.length) return '';
  let id = 3;
  const PRESET = { appear: [1, 0], fade: [10, 0], fly: [2, 4], zoom: [53, 16] };
  const SUB = { up: 4, down: 1, left: 2, right: 8 };
  const groups = steps.map((ids) => {
    const effects = ids.map((elId, k) => {
      const el = slide.els.find((e) => e.id === elId);
      const spid = spids.get(elId);
      if (!el || !spid) return '';
      const [preset, sub0] = PRESET[el.anim.type] ?? PRESET.fade;
      const sub = el.anim.type === 'fly' ? SUB[el.anim.dir ?? 'up'] : sub0;
      const tgt = `<p:tgtEl><p:spTgt spid="${spid}"/></p:tgtEl>`;
      const set = `<p:set><p:cBhvr><p:cTn id="${id++}" dur="1" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst></p:cTn>${tgt}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>`;
      const anim = (attr, from, to) => `<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="${id++}" dur="500" fill="hold"/>${tgt}<p:attrNameLst><p:attrName>${attr}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="${from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="${to}"/></p:val></p:tav></p:tavLst></p:anim>`;
      let body = set;
      if (el.anim.type === 'fade') body += `<p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="${id++}" dur="500"/>${tgt}</p:cBhvr></p:animEffect>`;
      if (el.anim.type === 'fly') {
        const d = el.anim.dir ?? 'up';
        if (d === 'up' || d === 'down') body += anim('ppt_y', d === 'up' ? '1+#ppt_h/2' : '0-#ppt_h/2', '#ppt_y');
        else body += anim('ppt_x', d === 'left' ? '1+#ppt_w/2' : '0-#ppt_w/2', '#ppt_x');
      }
      if (el.anim.type === 'zoom') body += anim('ppt_w', '0', '#ppt_w') + anim('ppt_h', '0', '#ppt_h');
      return `<p:par><p:cTn id="${id++}" presetID="${preset}" presetClass="entr" presetSubtype="${sub}" fill="hold" nodeType="${k === 0 ? 'clickEffect' : 'withEffect'}"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${body}</p:childTnLst></p:cTn></p:par>`;
    }).join('');
    return `<p:par><p:cTn id="${id++}" fill="hold"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst><p:par><p:cTn id="${id++}" fill="hold"><p:stCondLst><p:cond delay="0"/></p:stCondLst><p:childTnLst>${effects}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>`;
  });
  return (
    '<p:timing><p:tnLst><p:par><p:cTn id="1" dur="indefinite" restart="never" nodeType="tmRoot"><p:childTnLst>' +
    `<p:seq concurrent="1" nextAc="seek"><p:cTn id="2" dur="indefinite" nodeType="mainSeq"><p:childTnLst>${groups.join('')}</p:childTnLst></p:cTn>` +
    '<p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>' +
    '</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing>'
  );
}

/** A still for videos and sounds in PowerPoint (a dark frame with a play mark). */
async function posterPng() {
  const c = document.createElement('canvas');
  c.width = 640;
  c.height = 360;
  const g = c.getContext('2d');
  g.fillStyle = '#111';
  g.fillRect(0, 0, 640, 360);
  g.fillStyle = 'rgba(255,255,255,.85)';
  g.beginPath();
  g.moveTo(280, 130);
  g.lineTo(280, 230);
  g.lineTo(370, 180);
  g.closePath();
  g.fill();
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

function relsXml(rels) {
  return HEAD + `<Relationships xmlns="${PKG}">` + rels.map(([id, type, target, ext]) => `<Relationship Id="${id}" Type="${type}" Target="${escapeXml(target)}"${ext ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';
}

function notesXml(notes) {
  const paras = (notes || '').split('\n').map((l) => `<a:p>${l ? `<a:r><a:rPr lang="${LOCALE}" dirty="0"/><a:t>${escapeXml(l)}</a:t></a:r>` : ''}<a:endParaRPr lang="${LOCALE}"/></a:p>`).join('');
  return (
    HEAD +
    `<p:notes ${NSS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>` +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Folienbild"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>' +
    `<p:sp><p:nvSpPr><p:cNvPr id="3" name="${txt('Notizen')}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras || '<a:p><a:endParaRPr lang="${LOCALE}"/></a:p>'}</p:txBody></p:sp>` +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>'
  );
}

function themeXml(theme) {
  const c = (name, h) => `<a:${name}><a:srgbClr val="${h}"/></a:${name}>`;
  const font = theme.pptFont ?? 'Arial';
  const titleFont = theme.pptTitleFont ?? font;
  const fill3 = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>'.repeat(3);
  return (
    HEAD +
    `<a:theme xmlns:a="${NS_A}" name="${escapeXml(theme.name)}"><a:themeElements>` +
    `<a:clrScheme name="${escapeXml(theme.name)}">${c('dk1', hex(theme.text) ?? '000000')}${c('lt1', hex(theme.bg) ?? 'FFFFFF')}${c('dk2', hex(theme.title) ?? '000000')}${c('lt2', 'E7E6E6')}` +
    `${c('accent1', hex(theme.accent) ?? 'D71921')}${c('accent2', 'ED7D31')}${c('accent3', 'A5A5A5')}${c('accent4', 'FFC000')}${c('accent5', '5B9BD5')}${c('accent6', '70AD47')}${c('hlink', '0563C1')}${c('folHlink', '954F72')}</a:clrScheme>` +
    `<a:fontScheme name="Office"><a:majorFont><a:latin typeface="${escapeXml(titleFont)}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${escapeXml(font)}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Office"><a:fillStyleLst>${fill3}</a:fillStyleLst>` +
    `<a:lnStyleLst>${'<a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>'.repeat(3)}</a:lnStyleLst>` +
    `<a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${fill3}</a:bgFillStyleLst></a:fmtScheme>` +
    '</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>'
  );
}

/** DrawingML paragraphs for an element's text. */
function paragraphs(el, st, theme, addRel) {
  const box = document.createElement('div');
  box.innerHTML = clean(el.html || '');
  const algn = { left: 'l', center: 'ctr', right: 'r', justify: 'just' }[st.align] ?? 'l';
  const base = {
    sz: Math.round(st.size * PX_PT * 100),
    color: hex(st.color),
    font: el.font ?? firstFamily(el.role === 'title' || el.role === 'subtitle' ? (theme.pptTitleFont ?? theme.pptFont) : theme.pptFont),
    b: st.bold,
  };
  const out = [];

  const fmtOf = (n, f) => {
    const g = { ...f };
    const tag = n.tagName;
    if (tag === 'B' || tag === 'STRONG') g.b = true;
    if (tag === 'I' || tag === 'EM') g.i = true;
    if (tag === 'U') g.u = true;
    if (tag === 'S') g.s = true;
    if (tag === 'SUP') g.base = 30000;
    if (tag === 'SUB') g.base = -25000;
    const s = n.style;
    if (s.fontWeight) g.b = /bold|[6-9]00/.test(s.fontWeight);
    if (s.fontStyle) g.i = /italic|oblique/.test(s.fontStyle);
    const deco = s.textDecorationLine || s.textDecoration;
    if (deco) {
      g.u = deco.includes('underline');
      g.s = deco.includes('line-through');
    }
    if (hex(s.color)) g.color = hex(s.color);
    if (hex(s.backgroundColor)) g.hl = hex(s.backgroundColor);
    if (s.fontFamily) g.font = firstFamily(s.fontFamily);
    if (s.fontSize) {
      const m = s.fontSize.match(/^([\d.]+)(px|pt|em|%)$/);
      if (m) {
        const v = Number(m[1]);
        const px = { px: v, pt: v / PX_PT, em: v * (f.sz / 100 / PX_PT), '%': (v / 100) * (f.sz / 100 / PX_PT) }[m[2]];
        g.sz = Math.round(px * PX_PT * 100);
      }
    }
    if (tag === 'A' && /^(https?:|mailto:)/i.test(n.getAttribute('href') || '')) g.link = n.getAttribute('href');
    return g;
  };
  const rPr = (f) => {
    let a = ` lang="${LOCALE}" sz="${Math.max(100, f.sz)}"`;
    if (f.b) a += ' b="1"';
    if (f.i) a += ' i="1"';
    if (f.u) a += ' u="sng"';
    if (f.s) a += ' strike="sngStrike"';
    if (f.base) a += ` baseline="${f.base}"`;
    let x = '';
    if (f.color) x += solid(f.color);
    if (f.hl) x += `<a:highlight><a:srgbClr val="${f.hl}"/></a:highlight>`;
    if (f.font) x += `<a:latin typeface="${escapeXml(f.font)}"/>`;
    if (f.link) x += `<a:hlinkClick r:id="${addRel(`${NS_R}/hyperlink`, f.link, true)}"/>`;
    return `<a:rPr${a} dirty="0">${x}</a:rPr>`;
  };
  const runs = (n, f) => {
    let x = '';
    for (const c of n.childNodes) {
      if (c.nodeType === Node.TEXT_NODE) {
        const t = c.nodeValue.replace(/[\r\n]+/g, ' ');
        if (t) x += `<a:r>${rPr(f)}<a:t>${escapeXml(t)}</a:t></a:r>`;
      } else if (c.nodeType === Node.ELEMENT_NODE) {
        if (c.tagName === 'BR') x += `<a:br>${rPr(f)}</a:br>`;
        else if (!/^(UL|OL)$/.test(c.tagName)) x += runs(c, fmtOf(c, f));
      }
    }
    return x;
  };
  const para = (n, f, bullet, level) => {
    const own = n.style?.textAlign ? { left: 'l', center: 'ctr', right: 'r', justify: 'just' }[n.style.textAlign] : null;
    let ppr = ` algn="${own ?? algn}"`;
    let inner = '';
    if (bullet) {
      // Like the editor: text 1.15 em in per level, the bullet just before it, in the accent colour.
      const em = (f.sz / 100) * 12700;
      ppr += ` marL="${Math.round(1.15 * em * (level + 1))}" indent="-${Math.round(0.75 * em)}"${level ? ` lvl="${Math.min(level, 8)}"` : ''}`;
      const clr = hex(theme.accent) ? `<a:buClr><a:srgbClr val="${hex(theme.accent)}"/></a:buClr>` : '';
      inner = clr + (bullet === 'ol' ? '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>' : '<a:buFont typeface="Arial"/><a:buChar char="•"/>');
    } else inner = '<a:buNone/>';
    out.push(`<a:p><a:pPr${ppr}>${inner}</a:pPr>${runs(n, f)}<a:endParaRPr lang="${LOCALE}" sz="${Math.max(100, f.sz)}" dirty="0"/></a:p>`);
  };
  const walk = (parent, f, level) => {
    let loose = null;
    const flush = () => {
      if (loose) para(loose, f, null, 0);
      loose = null;
    };
    for (const n of parent.childNodes) {
      const tag = n.nodeType === Node.ELEMENT_NODE ? n.tagName : '';
      if (tag === 'UL' || tag === 'OL') {
        flush();
        for (const li of n.children) {
          if (li.tagName === 'LI') {
            para(li, fmtOf(li, f), tag.toLowerCase(), level);
            for (const sub of li.querySelectorAll(':scope > ul, :scope > ol')) walk(wrapOne(sub), f, level + 1);
          } else if (/^(UL|OL)$/.test(li.tagName)) walk(wrapOne(li), f, level + 1);
        }
      } else if (/^(P|H1|H2|H3|BLOCKQUOTE)$/.test(tag)) {
        flush();
        para(n, fmtOf(n, f), null, 0);
      } else {
        if (!loose) loose = document.createElement('span');
        loose.append(n.cloneNode(true));
      }
    }
    flush();
  };
  const wrapOne = (node) => {
    const d = document.createElement('div');
    d.append(node.cloneNode(true));
    return d;
  };
  walk(box, base, 0);
  return out.join('') || `<a:p><a:endParaRPr lang="${LOCALE}" sz="${base.sz}"/></a:p>`;
}

// ---------------------------------------------------------------- read

const escHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function resolve(base, target) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/').slice(0, -1);
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
const relsPath = (path) => path.replace(/[^/]+$/, (f) => `_rels/${f}.rels`);
function findDeep(el, name) {
  for (const c of el?.children ?? []) {
    if (c.name === name) return c;
    const f = findDeep(c, name);
    if (f) return f;
  }
  return null;
}

/** A .pptx file -> a deck (pictures as data: URLs). */
export async function readPptx(buffer) {
  const files = await readZip(buffer);
  const text = (path) => (files.has(path) ? new TextDecoder().decode(files.get(path)) : null);
  const xml = (path) => {
    const t = text(path);
    return t ? parseXml(t) : null;
  };
  const rels = (path) => {
    const map = new Map();
    const r = xml(relsPath(path));
    for (const x of kids(r, 'Relationship')) map.set(x.attrs.Id, { ...x.attrs, path: x.attrs.TargetMode === 'External' ? x.attrs.Target : resolve(path, x.attrs.Target) });
    return map;
  };

  let presPath = 'ppt/presentation.xml';
  const pkg = xml('_rels/.rels');
  const main = kids(pkg, 'Relationship').find((r) => r.attrs.Type?.endsWith('/officeDocument'));
  if (main) presPath = resolve('', main.attrs.Target);
  const pres = xml(presPath);
  if (!pres) throw new Error(txt('Keine PowerPoint-Datei (presentation.xml fehlt)'));
  const presRels = rels(presPath);
  const sz = kid(pres, 'sldSz')?.attrs ?? { cx: 12192000, cy: 6858000 };
  const cx = Number(sz.cx) || 12192000;
  const cy = Number(sz.cy) || 6858000;
  const ratio = Math.abs(cx / cy - 4 / 3) < 0.05 ? '4:3' : '16:9';
  const W = ratio === '4:3' ? 1200 : 1600;
  const s = H / cy; // slide units per EMU
  const offX = (W - cx * s) / 2;

  // Theme colours (via the first master's theme).
  const scheme = {};
  const masterRel = [...presRels.values()].find((r) => r.Type?.endsWith('/slideMaster'));
  if (masterRel) {
    const themeRel = [...rels(masterRel.path).values()].find((r) => r.Type?.endsWith('/theme'));
    const th = themeRel && xml(themeRel.path);
    const cs = findDeep(th, 'clrScheme');
    for (const c of cs?.children ?? []) {
      const v = kid(c, 'srgbClr')?.attrs.val ?? kid(c, 'sysClr')?.attrs.lastClr;
      if (v) scheme[c.name] = v;
    }
  }
  const MAP = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' };
  const colorFrom = (fill) => {
    if (!fill) return null;
    const c = kid(fill, 'srgbClr') ?? kid(fill, 'schemeClr') ?? kid(fill, 'sysClr') ?? kid(fill, 'prstClr');
    if (!c) return null;
    let v = c.name === 'srgbClr' ? c.attrs.val : c.name === 'schemeClr' ? scheme[MAP[c.attrs.val] ?? c.attrs.val] : c.name === 'sysClr' ? c.attrs.lastClr : { black: '000000', white: 'FFFFFF', red: 'FF0000' }[c.attrs.val];
    if (!v || !/^[0-9a-f]{6}$/i.test(v)) return null;
    // lumMod / lumOff (lighter and darker theme shades)
    const lumMod = Number(kid(c, 'lumMod')?.attrs.val ?? 100000) / 100000;
    const lumOff = Number(kid(c, 'lumOff')?.attrs.val ?? 0) / 100000;
    if (lumMod !== 1 || lumOff) {
      const n = parseInt(v, 16);
      v = [n >> 16, (n >> 8) & 255, n & 255].map((ch) => Math.round(Math.min(255, Math.max(0, ch * lumMod + 255 * lumOff))).toString(16).padStart(2, '0')).join('');
    }
    return `#${v.toLowerCase()}`;
  };

  const imageData = (path) => {
    const bytes = files.get(path);
    if (!bytes) return null;
    const ext = path.split('.').pop().toLowerCase();
    const type = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg' }[ext];
    if (!type) return null;
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(bin)}`;
  };

  /** Placeholders of a layout or master: key -> { xfrm, sz, anchor } */
  const placeholders = (path) => {
    const map = new Map();
    const doc = xml(path);
    const tree = findDeep(doc, 'spTree');
    for (const sp of kids(tree, 'sp')) {
      const ph = findDeep(kid(sp, 'nvSpPr'), 'ph');
      if (!ph) continue;
      const info = {
        xfrm: kid(kid(sp, 'spPr'), 'xfrm'),
        sz: Number(findDeep(kid(kid(sp, 'txBody'), 'lstStyle'), 'defRPr')?.attrs.sz) || null,
        anchor: kid(kid(sp, 'txBody'), 'bodyPr')?.attrs.anchor,
      };
      const type = ph.attrs.type ?? 'body';
      if (ph.attrs.idx) map.set(`idx:${ph.attrs.idx}`, info);
      if (!map.has(`type:${type}`)) map.set(`type:${type}`, info);
    }
    return map;
  };
  const masterStyles = new Map(); // master path -> { title, body }
  const stylesOf = (masterPath) => {
    if (masterStyles.has(masterPath)) return masterStyles.get(masterPath);
    const doc = xml(masterPath);
    const tx = findDeep(doc, 'txStyles');
    const lvl = (n) => findDeep(kid(tx, n), 'lvl1pPr');
    const out = {
      title: { sz: Number(kid(lvl('titleStyle'), 'defRPr')?.attrs.sz) || 4400, color: colorFrom(kid(kid(lvl('titleStyle'), 'defRPr'), 'solidFill')) },
      body: { sz: Number(kid(lvl('bodyStyle'), 'defRPr')?.attrs.sz) || 2800, color: colorFrom(kid(kid(lvl('bodyStyle'), 'defRPr'), 'solidFill')) },
      other: { sz: 1800 },
      bg: findDeep(kid(doc, 'cSld'), 'bg'),
    };
    masterStyles.set(masterPath, out);
    return out;
  };

  const slides = [];
  const masterFound = {};
  const masterOn = new Set(); // slides that had the master's parts
  const order = kids(kid(pres, 'sldIdLst'), 'sldId').map((x) => presRels.get(x.attrs.id)?.path).filter(Boolean);
  for (const path of order) {
    const doc = xml(path);
    if (!doc) continue;
    const srels = rels(path);
    const layoutPath = [...srels.values()].find((r) => r.Type?.endsWith('/slideLayout'))?.path;
    const masterPath = layoutPath && [...rels(layoutPath).values()].find((r) => r.Type?.endsWith('/slideMaster'))?.path;
    const layoutPh = layoutPath ? placeholders(layoutPath) : new Map();
    const masterPh = masterPath ? placeholders(masterPath) : new Map();
    const styles = masterPath ? stylesOf(masterPath) : { title: { sz: 4400 }, body: { sz: 2800 }, other: { sz: 1800 } };
    const els = [];
    const bySpid = new Map(); // shape id -> element (for animations)
    let groupId = null;

    const bgOf = (d) => colorFrom(kid(kid(findDeep(kid(d, 'cSld'), 'bg'), 'bgPr'), 'solidFill'));
    const bg = bgOf(doc) ?? (layoutPath && bgOf(xml(layoutPath))) ?? (masterPath && bgOf(xml(masterPath))) ?? (scheme.lt1 ? `#${scheme.lt1.toLowerCase()}` : '#ffffff');

    /** Position in slide units; t = group transform. */
    const place = (xfrm, t) => {
      const off = kid(xfrm, 'off')?.attrs;
      const ext = kid(xfrm, 'ext')?.attrs;
      if (!off || !ext) return null;
      let x = Number(off.x);
      let y = Number(off.y);
      let w = Number(ext.cx);
      let h = Number(ext.cy);
      if (t) {
        x = t.x + (x - t.chx) * t.sx;
        y = t.y + (y - t.chy) * t.sy;
        w *= t.sx;
        h *= t.sy;
      }
      const out = { x: Math.round(x * s + offX), y: Math.round(y * s), w: Math.round(w * s), h: Math.round(h * s) };
      const rot = Number(xfrm.attrs.rot || 0) / 60000;
      if (rot) out.rot = Math.round(rot);
      if (xfrm.attrs.flipH === '1') out.flipH = true;
      if (xfrm.attrs.flipV === '1') out.flipV = true;
      return out;
    };

    const textHtml = (txBody, defaults, bulletsByDefault) => {
      let html = '';
      let list = null;
      let first = { sz: null, algn: null };
      const close = () => {
        if (list) html += `</${list}>`;
        list = null;
      };
      for (const p of kids(txBody, 'p')) {
        const pPr = kid(p, 'pPr');
        const algn = pPr?.attrs.algn;
        if (first.algn === null) first.algn = algn ?? '';
        let bullet = null;
        if (kid(pPr, 'buAutoNum')) bullet = 'ol';
        else if (kid(pPr, 'buChar') || kid(pPr, 'buBlip')) bullet = 'ul';
        else if (!kid(pPr, 'buNone') && bulletsByDefault) bullet = 'ul';
        let inner = '';
        for (const r of p.children) {
          if (r.name === 'r' || r.name === 'fld') {
            const t = kid(r, 't')?.text ?? '';
            if (!t) continue;
            const pr = kid(r, 'rPr');
            const css = [];
            const sz = Number(pr?.attrs.sz) || null;
            if (sz && first.sz === null) first.sz = sz;
            if (sz && sz !== (first.sz ?? defaults.sz)) css.push(`font-size: ${Math.round(sz / 100 / PX_PT)}px`);
            const color = colorFrom(kid(pr, 'solidFill'));
            if (color) css.push(`color: ${color}`);
            const hl = colorFrom(kid(pr, 'highlight'));
            if (hl) css.push(`background-color: ${hl}`);
            const font = kid(pr, 'latin')?.attrs.typeface;
            if (font && !font.startsWith('+') && /^[\w .\-]{1,40}$/.test(font)) css.push(`font-family: ${font}`);
            let out = escHtml(t);
            if (pr?.attrs.b === '1') out = `<b>${out}</b>`;
            if (pr?.attrs.i === '1') out = `<i>${out}</i>`;
            if (pr?.attrs.u && pr.attrs.u !== 'none') out = `<u>${out}</u>`;
            if (pr?.attrs.strike && pr.attrs.strike !== 'noStrike') out = `<s>${out}</s>`;
            const baseline = Number(pr?.attrs.baseline || 0);
            if (baseline > 0) out = `<sup>${out}</sup>`;
            if (baseline < 0) out = `<sub>${out}</sub>`;
            if (css.length) out = `<span style="${css.join('; ')}">${out}</span>`;
            const link = kid(pr, 'hlinkClick')?.attrs.id;
            const target = link && srels.get(link);
            if (target?.TargetMode === 'External' && /^(https?:|mailto:)/i.test(target.Target)) out = `<a href="${escHtml(target.Target)}">${out}</a>`;
            inner += out;
          } else if (r.name === 'br') inner += '<br>';
        }
        const style = algn && ['ctr', 'r', 'just'].includes(algn) && algn !== first.algn ? ` style="text-align: ${{ ctr: 'center', r: 'right', just: 'justify' }[algn]}"` : '';
        if (bullet && inner) {
          if (list !== bullet) {
            close();
            html += `<${bullet}>`;
            list = bullet;
          }
          html += `<li${style}>${inner}</li>`;
        } else {
          close();
          html += `<p${style}>${inner || '<br>'}</p>`;
        }
      }
      close();
      return { html, sz: first.sz, algn: first.algn };
    };

    const walk = (tree, t) => {
      for (const node of tree.children) {
        if (node.name === 'grpSp') {
          const x = kid(kid(node, 'grpSpPr'), 'xfrm');
          const off = kid(x, 'off')?.attrs;
          const ext = kid(x, 'ext')?.attrs;
          const chOff = kid(x, 'chOff')?.attrs;
          const chExt = kid(x, 'chExt')?.attrs;
          if (!off || !ext || !chOff || !chExt) {
            walk(node, t);
            continue;
          }
          let g = { x: Number(off.x), y: Number(off.y), chx: Number(chOff.x), chy: Number(chOff.y), sx: Number(ext.cx) / (Number(chExt.cx) || 1), sy: Number(ext.cy) / (Number(chExt.cy) || 1) };
          if (t) g = { x: t.x + (g.x - t.chx) * t.sx, y: t.y + (g.y - t.chy) * t.sy, chx: g.chx, chy: g.chy, sx: g.sx * t.sx, sy: g.sy * t.sy };
          // A PowerPoint group stays a group (nested ones become part of the outer one).
          const outer = groupId;
          groupId ??= uid();
          walk(node, g);
          groupId = outer;
        } else if (node.name === 'graphicFrame') {
          const pos = place(kid(node, 'xfrm'), t);
          const tbl = findDeep(node, 'tbl');
          const chartRef = findDeep(node, 'chart');
          let el = null;
          if (pos && tbl) el = readTable(tbl, pos, textHtml);
          else if (pos && chartRef?.attrs.id && srels.get(chartRef.attrs.id)) el = readChart(xml(srels.get(chartRef.attrs.id).path), pos);
          if (el) {
            register(node, el);
            els.push(el);
          }
        } else if (node.name === 'pic' && /^Logo \d+$/.test(kid(kid(node, 'nvPicPr'), 'cNvPr')?.attrs.name ?? '')) {
          const pos = place(kid(kid(node, 'spPr'), 'xfrm'), t);
          const rid = findDeep(kid(node, 'blipFill'), 'blip')?.attrs.embed;
          const src = rid && srels.get(rid) && imageData(srels.get(rid).path);
          if (pos && src) masterFound.logo = { src, corner: `${pos.y < H / 2 ? 't' : 'b'}${pos.x < W / 2 ? 'l' : 'r'}`, size: pos.w };
          masterOn.add(slides.length);
        } else if (node.name === 'pic') {
          const spPr = kid(node, 'spPr');
          const pos = place(kid(spPr, 'xfrm'), t);
          const nvPr = kid(kid(node, 'nvPicPr'), 'nvPr');
          const mediaRef = findDeep(nvPr, 'media') ?? null;
          const vf = kid(nvPr, 'videoFile') ?? kid(nvPr, 'audioFile');
          if (pos && (mediaRef || vf)) {
            // Videos and sounds: the embedded file, if it is in the package.
            const rel = srels.get(mediaRef?.attrs.embed) ?? srels.get(vf?.attrs.link);
            const src = rel && rel.TargetMode !== 'External' && imageData(rel.path);
            if (src) {
              const el = { id: uid(), type: 'media', media: kid(nvPr, 'audioFile') || src.startsWith('data:audio') ? 'audio' : 'video', ...pos, src };
              register(node, el);
              els.push(el);
            }
            continue;
          }
          const blipFill = kid(node, 'blipFill');
          const blip = findDeep(blipFill, 'blip');
          const rid = blip?.attrs.embed;
          const src = rid && srels.get(rid) && imageData(srels.get(rid).path);
          if (pos && src) {
            const el = { id: uid(), type: 'image', ...pos, src };
            const sr = kid(blipFill, 'srcRect')?.attrs;
            if (sr) {
              const c = { l: Number(sr.l || 0) / 100000, t: Number(sr.t || 0) / 100000, r: Number(sr.r || 0) / 100000, b: Number(sr.b || 0) / 100000 };
              if (c.l || c.t || c.r || c.b) el.crop = c;
            }
            const prst = kid(spPr, 'prstGeom')?.attrs.prst;
            if (prst === 'ellipse') el.radius = 'circle';
            else if (prst === 'roundRect') el.radius = Math.round(Math.min(el.w, el.h) * 0.16);
            const amt = kid(blip, 'alphaModFix')?.attrs.amt;
            if (amt) el.opacity = Math.max(0.05, Number(amt) / 100000);
            const ln = kid(spPr, 'ln');
            const lc = ln && !kid(ln, 'noFill') && colorFrom(kid(ln, 'solidFill'));
            if (lc) el.border = { color: lc, w: Math.max(1, Math.round((Number(ln.attrs.w) || 12700) * s)) };
            if (findDeep(kid(spPr, 'effectLst'), 'outerShdw')) el.shadow = true;
            register(node, el);
            els.push(el);
          }
        } else if (node.name === 'cxnSp' || (node.name === 'sp' && /^(line|straightConnector1)$/.test(kid(kid(node, 'spPr'), 'prstGeom')?.attrs.prst ?? ''))) {
          const spPr = kid(node, 'spPr');
          const pos = place(kid(spPr, 'xfrm'), t);
          if (!pos) continue;
          const ln = kid(spPr, 'ln');
          const arrow = ['tailEnd', 'headEnd'].some((k) => kid(ln, k) && kid(ln, k).attrs.type !== 'none');
          if (kid(ln, 'headEnd') && kid(ln, 'headEnd').attrs.type !== 'none' && !(kid(ln, 'tailEnd') && kid(ln, 'tailEnd').attrs.type !== 'none')) {
            pos.flipH = !pos.flipH || undefined;
            pos.flipV = !pos.flipV || undefined;
          }
          const lineEl = { id: uid(), type: 'shape', geom: arrow ? 'arrow' : 'line', ...pos, stroke: colorFrom(kid(ln, 'solidFill')) ?? '#000000', strokeW: Math.max(1, Math.round((Number(ln?.attrs.w) || 12700) * s)) };
          register(node, lineEl);
          els.push(lineEl);
        } else if (node.name === 'sp' && /^(Fußzeile|Datum|Foliennummer|Footer|Date|Slide number) \d+$/.test(kid(kid(node, 'nvSpPr'), 'cNvPr')?.attrs.name ?? '')) {
          // Our Folienmaster, written onto every slide: back into the master.
          const kindName = kid(kid(node, 'nvSpPr'), 'cNvPr').attrs.name.split(' ')[0];
          if (/^(Fußzeile|Footer)$/.test(kindName)) masterFound.footer = findAll(node, 't').map((x) => x.text).join('');
          else if (/^Dat(um|e)$/.test(kindName)) masterFound.date = true;
          else masterFound.num = true;
          masterOn.add(slides.length);
        } else if (node.name === 'sp') {
          const nv = kid(node, 'nvSpPr');
          const ph = findDeep(nv, 'ph');
          const spPr = kid(node, 'spPr');
          let xfrm = kid(spPr, 'xfrm');
          const type = ph?.attrs.type ?? (ph ? 'body' : null);
          const inherit = ph && (layoutPh.get(`idx:${ph.attrs.idx}`) ?? layoutPh.get(`type:${type}`) ?? masterPh.get(`idx:${ph.attrs.idx}`) ?? masterPh.get(`type:${type}`) ?? (type === 'ctrTitle' ? layoutPh.get('type:title') ?? masterPh.get('type:title') : null));
          if (!xfrm) xfrm = inherit?.xfrm;
          const pos = xfrm && place(xfrm, t);
          if (!pos) continue;
          const role = type === 'title' || type === 'ctrTitle' ? 'title' : type === 'subTitle' ? 'subtitle' : type ? 'body' : null;
          if (type && ['dt', 'ftr', 'sldNum', 'sldImg', 'hdr'].includes(type)) continue;
          const st = role === 'title' ? styles.title : role ? styles.body : styles.other;
          const txBody = kid(node, 'txBody');
          const bodyPr = kid(txBody, 'bodyPr');
          const { html, sz, algn } = txBody ? textHtml(txBody, { sz: inherit?.sz ?? st.sz }, role === 'body') : { html: '' };
          const prst = kid(spPr, 'prstGeom')?.attrs.prst;
          const fill = kid(spPr, 'noFill') ? null : colorFrom(kid(spPr, 'solidFill')) ?? (kid(node, 'style') && !kid(spPr, 'noFill') && prst ? colorFrom(findDeep(kid(node, 'style'), 'fillRef')) : null);
          const ln = kid(spPr, 'ln');
          const stroke = ln && !kid(ln, 'noFill') ? colorFrom(kid(ln, 'solidFill')) : null;
          const hasText = html && html.replace(/<[^>]+>/g, '').trim();
          if (!hasText && !fill && !stroke) continue; // empty placeholder
          const size = Math.round((sz ?? inherit?.sz ?? st.sz) / 100 / PX_PT);
          const el = {
            id: uid(),
            type: fill || stroke || (prst && prst !== 'rect') ? 'shape' : 'text',
            ...pos,
            html: hasText ? html : '',
            size,
            color: st.color ?? (scheme.dk1 ? `#${scheme.dk1.toLowerCase()}` : '#000000'),
            align: { ctr: 'center', r: 'right', just: 'justify' }[algn] ?? 'left',
            valign: { ctr: 'middle', b: 'bottom' }[bodyPr?.attrs.anchor ?? inherit?.anchor] ?? 'top',
          };
          if (el.type === 'shape') {
            el.geom = PRST_TO_GEOM[prst] ?? (kid(spPr, 'custGeom') ? GEOM_BY_LABEL[(kid(nv, 'cNvPr')?.attrs.name ?? '').replace(/ \d+$/, '')] : null) ?? 'rect';
            el.fill = fill ?? 'none';
            el.stroke = stroke ?? 'none';
            el.strokeW = stroke ? Math.max(1, Math.round((Number(ln?.attrs.w) || 12700) * s)) : 0;
          } else if (role) {
            el.role = role;
            if (role === 'title') el.bold = false; // the file's own weight is in the runs
          }
          if (findDeep(kid(spPr, 'effectLst'), 'outerShdw')) el.shadow = true;
          const alpha = kid(findDeep(kid(spPr, 'solidFill'), 'srgbClr'), 'alpha')?.attrs.val;
          if (alpha && el.type === 'shape') el.opacity = Math.max(0.05, Number(alpha) / 100000);
          register(node, el);
          els.push(el);
        }
      }
    };
    /** Remember the element for animations, and put it in the group being read. */
    function register(node, el) {
      const nv = node.children.find((c) => /^nv.*Pr$/.test(c.name));
      const spid = kid(nv, 'cNvPr')?.attrs.id;
      if (spid) bySpid.set(spid, el);
      if (groupId) el.group = groupId;
    }
    walk(findDeep(doc, 'spTree'), null);

    // Click animations: each click group of the main sequence is one step.
    const timing = kid(doc, 'timing');
    const mainSeq = timing && findAll(timing, 'cTn').find((c) => c.attrs.nodeType === 'mainSeq');
    let stepNo = 0;
    for (const clickPar of kids(kid(mainSeq, 'childTnLst'), 'par')) {
      stepNo++;
      for (const ctn of findAll(clickPar, 'cTn')) {
        if (ctn.attrs.presetClass !== 'entr') continue;
        const spid = findDeep(ctn, 'spTgt')?.attrs.spid;
        const el = spid && bySpid.get(spid);
        if (!el || el.anim) continue;
        const preset = Number(ctn.attrs.presetID);
        const type = preset === 1 ? 'appear' : preset === 2 ? 'fly' : [53, 23, 21].includes(preset) ? 'zoom' : 'fade';
        el.anim = { type, step: stepNo };
        if (type === 'fly') el.anim.dir = { 1: 'down', 2: 'left', 4: 'up', 8: 'right' }[Number(ctn.attrs.presetSubtype)] ?? 'up';
      }
    }

    // Comments: PowerPoint's classic and modern ones.
    const comments = [];
    const legacyRel = [...srels.values()].find((r) => r.Type?.endsWith('/comments') && !r.Type.includes('2018'));
    if (legacyRel) {
      const authorDoc = [...presRels.values()].find((r) => r.Type?.endsWith('/commentAuthors'));
      const names = new Map(kids(authorDoc && xml(authorDoc.path), 'cmAuthor').map((a) => [a.attrs.id, a.attrs.name]));
      for (const c of kids(xml(legacyRel.path), 'cm')) {
        const text = kid(c, 'text')?.text ?? '';
        if (text.trim()) comments.push({ id: `c${uid()}`, by: names.get(c.attrs.authorId) ?? '', at: c.attrs.dt ?? '', text, replies: [] });
      }
    }
    const modernRel = [...srels.values()].find((r) => r.Type?.includes('/2018/10/relationships/comments'));
    if (modernRel) {
      const authorsRel = [...presRels.values()].find((r) => r.Type?.includes('/2018/10/relationships/authors'));
      const names = new Map(kids(authorsRel && xml(authorsRel.path), 'author').map((a) => [a.attrs.id, a.attrs.name]));
      const textOf = (n) => findAll(n, 't').map((t) => t.text).join('');
      for (const c of kids(xml(modernRel.path), 'cm')) {
        comments.push({
          id: `c${uid()}`, by: names.get(c.attrs.authorId) ?? '', at: c.attrs.created ?? '', text: textOf(kid(c, 'txBody')),
          replies: kids(kid(c, 'replyLst'), 'reply').map((r) => ({ by: names.get(r.attrs.authorId) ?? '', at: r.attrs.created ?? '', text: textOf(kid(r, 'txBody')) })),
          ...(c.attrs.status === 'resolved' ? { done: true } : {}),
        });
      }
    }

    // Speaker notes
    let notes = '';
    const notesRel = [...srels.values()].find((r) => r.Type?.endsWith('/notesSlide'));
    const nd = notesRel && xml(notesRel.path);
    if (nd) {
      for (const sp of kids(findDeep(nd, 'spTree'), 'sp')) {
        if (findDeep(kid(sp, 'nvSpPr'), 'ph')?.attrs.type !== 'body') continue;
        notes = kids(kid(sp, 'txBody'), 'p').map((p) => p.children.filter((r) => r.name === 'r').map((r) => kid(r, 't')?.text ?? '').join('')).join('\n').trim();
      }
    }
    const slideOut = { id: uid(), bg, notes, els };
    if (doc.attrs?.show === '0') slideOut.hidden = true;
    const tr = kid(doc, 'transition') ?? findDeep(kid(doc, 'AlternateContent'), 'transition');
    if (tr) {
      const kind = tr.children.find((c) => c.name !== 'sndAc' && c.name !== 'extLst')?.name;
      const type = { fade: 'fade', push: 'push', wipe: 'wipe', zoom: 'zoom', cover: 'cover', pull: 'cover', split: 'wipe', dissolve: 'fade', cut: null }[kind];
      if (type) slideOut.trans = { type, dur: { fast: 300, med: 600, slow: 1100 }[tr.attrs.spd] ?? (Number(tr.attrs.dur) || 600) };
      if (tr.attrs.advTm) slideOut.auto = Math.max(1, Math.round(Number(tr.attrs.advTm) / 1000));
    }
    if (comments.length) slideOut.comments = comments;
    slides.push(slideOut);
  }
  if (!slides.length) throw new Error(txt('Die Datei enthält keine Folien'));
  const presProps = [...presRels.values()].find((r) => r.Type?.endsWith('/presProps'));
  const loop = presProps && kid(xml(presProps.path), 'showPr')?.attrs.loop === '1';
  const out = { v: 1, ratio, theme: 'klar', slides };
  if (loop) out.auto = { sec: 5, loop: true };
  if (masterOn.size) {
    out.master = masterFound;
    if (!masterOn.has(0) && slides.length > 1) out.master.skipFirst = true;
  }
  return out;

  /** A DrawingML table -> a table element. */
  function readTable(tbl, pos, textHtml) {
    const rows = kids(tbl, 'tr').map((tr) => kids(tr, 'tc').filter((tc) => !tc.attrs.hMerge && !tc.attrs.vMerge).map((tc) => ({ html: textHtml(kid(tc, 'txBody'), { sz: 1800 }, false).html })));
    if (!rows.length) return null;
    const widths = kids(kid(tbl, 'tblGrid'), 'gridCol').map((g) => Number(g.attrs.w) || 1);
    const ncols = Math.max(...rows.map((r) => r.length));
    const total = widths.slice(0, ncols).reduce((a, b) => a + b, 0) || 1;
    const firstSz = Number(findDeep(tbl, 'rPr')?.attrs.sz) || 1800;
    return {
      id: uid(), type: 'table', ...pos,
      rows: rows.map((r) => Array.from({ length: ncols }, (_, i) => r[i] ?? { html: '' })),
      cols: Array.from({ length: ncols }, (_, i) => (widths[i] ?? total / ncols) / total),
      header: kid(tbl, 'tblPr')?.attrs.firstRow === '1',
      tstyle: kid(tbl, 'tblPr')?.attrs.bandRow === '1' ? 'stripes' : 'accent',
      size: Math.round(firstSz / 100 / PX_PT),
    };
  }

  /** A chart part -> a chart element (from the data written in it). */
  function readChart(doc, pos) {
    const plot = findDeep(doc, 'plotArea');
    const kindNode = plot?.children.find((c) => /Chart$/.test(c.name));
    if (!kindNode) return null;
    const barDir = kid(kindNode, 'barDir')?.attrs.val;
    const kind = kindNode.name === 'pieChart' || kindNode.name === 'pie3DChart' ? 'pie'
      : kindNode.name === 'doughnutChart' ? 'doughnut'
      : /^line/.test(kindNode.name) ? 'line'
      : barDir === 'bar' ? 'bar' : 'column';
    const pts = (n) => findAll(n, 'pt').sort((a, b) => Number(a.attrs.idx) - Number(b.attrs.idx)).map((p) => kid(p, 'v')?.text ?? '');
    const sers = kids(kindNode, 'ser');
    if (!sers.length) return null;
    const labels = pts(kid(sers[0], 'cat'));
    const series = sers.map((sr, k) => {
      const tx = kid(sr, 'tx');
      const name = kid(tx, 'v')?.text ?? pts(tx)[0] ?? txt`Reihe ${k + 1}`;
      const vals = pts(kid(sr, 'val')).map(Number);
      return { name, values: (labels.length ? labels : vals).map((_, i) => vals[i] || 0) };
    });
    return { id: uid(), type: 'chart', ...pos, chart: { kind, labels: labels.length ? labels : series[0].values.map((_, i) => String(i + 1)), series, legend: !!findDeep(doc, 'legend') } };
  }
}

const GEOM_BY_LABEL = Object.fromEntries(Object.entries(GEOMS).map(([k, g]) => [g.label, k]));

/** PowerPoint presets back to our shapes. */
const PRST_TO_GEOM = Object.fromEntries(Object.entries(GEOMS).filter(([k, g]) => g.prst && k !== 'arrow' && k !== 'line').map(([k, g]) => [g.prst, k]));
Object.assign(PRST_TO_GEOM, { star4: 'star5', star6: 'star5', octagon: 'hexagon', wedgeRectCallout: 'bubble', wedgeEllipseCallout: 'bubble', cloudCallout: 'bubble', homePlate: 'chevron', flowChartProcess: 'rect', flowChartAlternateProcess: 'roundRect', snip1Rect: 'rect' });

function findAll(el, name, out = []) {
  for (const c of el?.children ?? []) {
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}
