/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { Application, Field, Table } from './application';
import { findNode, validatePage, type DesignerNode, type PageSchema } from './pageModel';
import { fieldFor } from './recordFields';

type Site = NonNullable<Application['site']>;
type Style = NonNullable<DesignerNode['style']>;
type Scene = 'lake' | 'court' | 'forest' | 'bridge' | 'camp';

/** A button owns one action. Changing it must replace the entire binding, including in an instance. */
export const buttonActions = ['data-section-action', 'data-page', 'data-detail', 'data-shop-action', 'data-create', 'data-edit'] as const;

/** Original, self-contained illustrations travel with the design archive and the offline build. */
function illustration(scene: Scene) {
	const artwork = {
		camp: `
			<defs>
				<linearGradient id="bottle"><stop stop-color="#21483f"/><stop offset=".35" stop-color="#518065"/><stop offset="1" stop-color="#153d36"/></linearGradient>
				<radialGradient id="glow"><stop stop-color="#fffee5"/><stop offset="1" stop-color="#ffd58c"/></radialGradient>
			</defs>
			<path fill="#efe3c8" d="M0 0h800v600H0z"/>
			<circle cx="476" cy="252" r="219" fill="#e0ceaa"/>
			<path fill="#ccaf83" d="M0 357h800v243H0z"/>
			<path fill="#ad8e66" d="M0 470h800v130H0z"/>
			<path fill="#e8dac0" d="m46 430 235-76 227 63 139-17 139 124-232 42-210-9z"/>
			<path fill="#faf3dc" d="m46 430 235-76 63 203zm298 127 164-140 46 149z"/>
			<path fill="none" stroke="#baa984" stroke-width="3" d="m124 464 190-55 145 68 107-26 105 90m-484-58 117-28 72 41-29 29m278-55 83 45-50 16"/>
			<ellipse fill="#927b61" opacity=".48" cx="432" cy="448" rx="255" ry="28"/>
			<path fill="#8d4127" d="M402 233c-28-175 236-175 210 0h-10c17-162-208-162-190 0z"/>
			<rect fill="#293e36" x="450" y="140" width="110" height="62" rx="12"/>
			<path fill="#bc5b32" d="M390 238q20-69 115-69t115 69z"/>
			<path fill="#813923" d="M388 228h234v15H388z"/>
			<rect fill="url(#glow)" x="423" y="244" width="164" height="155" rx="48"/>
			<path fill="#fffbd6" d="M480 378q-31-36 16-102l-2 37q24-20 22-38 50 80 8 103z"/>
			<path fill="none" stroke="#593626" stroke-width="8" d="M418 239v145m174-145v145M413 253l183 117m0-117L413 370"/>
			<path fill="#b4512c" d="M413 376h184l22 61q-100 27-227 0z"/>
			<circle cx="506" cy="412" r="18" fill="#633723"/><circle cx="506" cy="411" r="9" fill="#e4b66b"/>
			<rect fill="#1a3630" x="217" y="68" width="122" height="79" rx="15"/>
			<rect fill="#daa462" x="209" y="130" width="138" height="19" rx="5"/>
			<path fill="url(#bottle)" d="M217 149h122q0 19 17 36t15 44v191q0 24-18 26H203q-18-2-18-26V229q-2-27 15-44t17-36z"/>
			<path fill="#173c32" d="M185 412h186v20q0 14-19 14H204q-19 0-19-14z"/>
			<path fill="#f6edd0" d="m224 305 42-56 15 20 13-18 43 54zm10 11h92v4h-92z"/>
			<path fill="#f1e3bb" d="M135 347q-87 0-87 64t94 64v-20q-74 0-74-44t67-44z"/>
			<path fill="#f5ebcf" d="M112 333h180v133q0 25-26 25H138q-26 0-26-25z"/>
			<ellipse cx="202" cy="333" rx="91" ry="17" stroke="#23483a" fill="#f8f1dd" stroke-width="8"/>
			<ellipse cx="202" cy="337" rx="73" ry="9" fill="#73432a"/>
			<path fill="#bf5a2e" d="m201 371 32 51h-15l21 27h-76l21-27h-15z"/>
			<g fill="none" stroke="#285943" stroke-width="11" stroke-linecap="round">
				<path d="M811 291Q680 336 570 516m91-111 19-82m-40 105 99-16m-137 68 85-14m-56-25 27-89m21 37 84-19m-31-27 8-77"/>
			</g>
		`,
		lake: `
			<defs>
				<linearGradient id="sky" x2="0" y2="1"><stop stop-color="#b3c8c5"/><stop offset=".7" stop-color="#fae4c2"/></linearGradient>
				<linearGradient id="water" x2="0" y2="1"><stop stop-color="#c0d3c4"/><stop offset="1" stop-color="#689e9b"/></linearGradient>
				<path id="fir" d="M0 0l-6 25 3-1-8 21 5-2-10 24 6-2-10 24 16-3v12h8V86l16 3-10-24 6 2-10-24 5 2-8-21 3 1z"/>
			</defs>
			<path fill="url(#sky)" d="M0 0h800v600H0z"/>
			<circle fill="#fffbdb" cx="504" cy="173" r="78"/>
			<path fill="#fff6de" opacity=".72" d="M65 87h206l-33-5H182l-24-4-48 5zm328 132 49-7 54 4h101l67 5z"/>
			<path fill="#98b7ab" d="M0 286 93 208l38 8 77-55 74 39 17-6 122 89 44-8 85-43 31 9 87-70 132 41v212H0z"/>
			<path fill="#789f92" d="M0 320 80 269l42 7 96-32 99 39 72 43 76-20 54-24 66 5 90-78 45 1 80-34v249H0z"/>
			<path fill="#e1e0c8" opacity=".78" d="M0 291q188-4 276 20t312-2l70 28H0z"/>
			<path fill="#50827a" d="M800 85 690 192l-43 68-56 26-50 63-75 21-54 49H0V207l89 37 82 62 72 13 67 31 117 29L800 361z"/>
			<path fill="#34635f" d="M0 266q171 57 215 116l155 35H0zm800-17-109 60-70 36-98 66h277z"/>
			<path fill="url(#water)" d="M0 409h800v191H0z"/>
			<path fill="#fff2c6" opacity=".74" d="M398 422h172l-77 4zm39 18h108l-58 4zm-55 28h149l-94 4zm49 23h172l-80 6zm-20 33h99l-56 4z"/>
			<path fill="#3c746d" d="M800 362 662 385l-82 40 152 12-127 27 195 59zM0 346l155 49 146 26-143 31 71 17L0 530z"/>
			<g fill="#295750">
				<use href="#fir" x="113" y="293"/><use href="#fir" x="142" y="319"/><use href="#fir" x="165" y="307"/>
				<use href="#fir" x="265" y="336"/><use href="#fir" x="292" y="314"/>
				<use href="#fir" x="687" y="268"/><use href="#fir" x="703" y="300"/><use href="#fir" x="666" y="302"/>
			</g>
			<path fill="#233f3f" d="M0 404 180 396l99 11 108 8-61 14-160 9L0 463Z"/>
			<path fill="#bd8959" d="M186 341h82v64h-82z"/><path fill="#f7d89d" d="M268 341h96v64h-96z"/>
			<path fill="#1f4140" d="m154 350 81-49h79l79 49Z"/>
			<path fill="#945d3c" d="m154 350 81-49 54 49Z"/>
			<path stroke="#624432" stroke-width="6" d="M278 350v55m18-55v55m18-55v55m18-55v55m18-55v55m-164-1h194"/>
			<path stroke="#fdedbf" stroke-width="3" d="M220 359v27m10-27v27m10-27v27"/>
			<g fill="#143f3f"><use href="#fir" transform="translate(39 163)scale(3.3)"/><use href="#fir" transform="translate(86 219)scale(2.3)"/>
				<use href="#fir" transform="translate(747 211)scale(2.7)"/><use href="#fir" transform="translate(688 318)scale(1.9)"/>
				<path d="M0 438q98 44 189 49l-103 20 189 29 73 64H0zm800-15L653 498l109 11-144 42-75 49h257z"/>
			</g>
			<path fill="none" stroke="#264c4a" stroke-width="3" stroke-linecap="round" d="M321 104q10-1 16 8 2-11 14-14m-75 27q7 0 11 5 3-6 10-8m63 9q5-1 11 4 4-6 10-6"/>
		`,
		court: `
			<path fill="#e6dcc7" d="M0 0h800v600H0z"/>
			<path fill="#cc9467" d="M0 400 800 286v314H0z"/>
			<path fill="#ae6441" d="M0 0h522v600H0z"/><path fill="#edc7a0" d="M0 0h470v600H0z"/>
			<path fill="#553f35" d="M98 600V274a168 168 0 01336 0v326z"/>
			<path fill="#9eb6a5" d="M151 600V282a146 146 0 01283-50v368z"/>
			<path fill="#e9dfca" d="m151 383 283-58v275H151z"/><path fill="#927058" d="m151 590 283-150v160H151z"/>
			<circle cx="286" cy="267" r="76" fill="#c7693a"/><circle cx="350" cy="312" r="56" fill="#da8340"/>
			<path stroke="#65442d" stroke-width="9" d="M293 277v186m-1-87 64-69"/>
			<path fill="#333e31" d="M740 600 618 0h21l75 291 86-112v38l-80 103 80 259v21z"/>
			<g fill="#50664e"><circle cx="556" cy="30" r="130"/><circle cx="716" cy="46" r="158"/><circle cx="772" cy="152" r="88"/></g>
			<path fill="#394f3e" d="M0 525 99 457v143H0zm486 75q63-187 132-60 47-156 182-59v119Z"/>
		`,
		bridge: `
			<path fill="#a5c5cd" d="M0 0h800v600H0z"/><circle fill="#fff2c4" cx="241" cy="137" r="68"/>
			<path fill="#678e9c" d="M0 116 212 280l121-60 151 85 144-148 96 36 76-80v262H0z"/>
			<path fill="#305663" d="m0 190 118 83 122 38 87 50 202-42 271-129v178H0z"/>
			<path fill="#c9d5cc" d="M0 362h800v238H0z"/><path fill="#557e85" d="M0 362h286L64 453l275 48L0 588zm800 0H559l108 102-164 53 297 49Z"/>
			<path fill="#ebd9b9" d="M0 302q400-207 800 0v62H590q-190-195-380 0H0z"/>
			<path d="M0 273q400-205 800 0m-800 25q400-205 800 0" fill="none" stroke="#984d37" stroke-width="12"/>
			<path fill="#d69063" d="M210 362q190-190 380 0h-26q-160-151-322 0z"/>
			<path fill="#fcf4d6" d="M249 375h222l-143 4zm-38 71h181l-88 4zm209 102h209l-87 6z"/>
		`,
		forest: `
			<path fill="#e4d9ae" d="M0 0h800v600H0z"/>
			<path fill="#a7b58b" d="M0 310Q401 12 800 247v353H0z"/>
			<path fill="#7f9870" d="M0 242q317 21 800 186v172H0z"/>
			<path fill="#34594e" d="M0 580q140-239 800-322v342H0z"/>
			<path fill="#d89c63" d="M358 377q253 10 141 56T509 600H196q-78-93 177-159t-15-64"/>
			<g fill="#22473e">
				<path d="M103 0h31v475h-44zm589 0h28l42 480h-64zM512 0h17v377h-29zM250 0h17l14 418h-26z"/>
				<ellipse cx="180" cy="12" rx="250" ry="106"/><ellipse cx="545" cy="28" rx="245" ry="69"/>
			</g>
			<g fill="#133b37"><path d="M0 378q165 15 236 99-73 53-10 123H0zm800-145q-226 130-317 255 31 81 177 112h140z"/>
			<path d="M45 0h42l-2 486H17zM586 0h44l71 487h-68z"/>
			<ellipse cx="113" cy="150" rx="105" ry="85"/><ellipse cx="717" cy="88" rx="166" ry="130"/></g>
		`
	};
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">${artwork[scene]}</svg>`;
	return 'data:image/svg+xml,' + encodeURIComponent(svg.replace(/\s+</g, '<'));
}

/** Composed templates and the inspector use the same editable material tree. */
export function group(id: string, title: string, children: DesignerNode[], style: Style = {}, row = false): DesignerNode {
	return {
		id, title, componentName: 'Container', isContainer: true, children, style,
		props: { direction: row ? 'row' : 'col', gap: 'md', className: row ? 'site-row' : '' }
	};
}

export function text(id: string, title: string, content: string, style: Style, as = 'p'): DesignerNode {
	return {
		id, title, componentName: 'Text', props: { children: content, as },
		style: { width: '100%', lineHeight: 1.8, whiteSpace: 'pre-line', color: '#405852', ...style }
	};
}

export function picture(id: string, alt: string, scene: Scene, style: Style = {}): DesignerNode {
	return {
		id, title: '图片', componentName: 'Image',
		props: { alt, src: illustration(scene), fill: true, rounded: 'none', className: 'site-image' },
		style: { width: '100%', aspectRatio: '4 / 3', height: 'auto', ...style }
	};
}

function button(id: string, label: string, destination: string): DesignerNode {
	return {
		id, title: label, componentName: 'Button', props: { children: label, 'data-page': destination },
		style: { backgroundColor: 'var(--site-accent)', color: '#ffffff', height: 42, paddingInline: 24, borderRadius: 22 }
	};
}

export const heading: Style = {
	fontFamily: '"Songti SC", "Noto Serif CJK SC", serif', fontWeight: 600, lineHeight: 1.35,
	fontSize: 'clamp(24px, 3vw, 36px)', letterSpacing: '0.025em', color: '#173e37'
};

function feature(destination: string) {
	const copy = group('intro', '介绍', [
		text('category', '小标题', 'SHANLAN    /    景观与建筑', { color: 'var(--site-accent)', fontSize: 12, fontWeight: 600, letterSpacing: '0.13em' }),
		text('headline', '主标题', '山林之间，\n一方庭院。', { ...heading, fontSize: 'clamp(32px, 5vw, 64px)', lineHeight: 1.2 }, 'h1'),
		text('description', '简介', '我们在江南设计庭院、民宿与公共空间。从一棵老树、一段水岸开始，留住土地原有的记忆。', { maxWidth: 385, fontSize: 15 }),
		button('explore', '查看作品  →', destination)
	], { flex: '4 1 0', minWidth: 0, justifyContent: 'center', padding: 'clamp(24px, 5vw, 68px)' });
	return group('feature', '封面图文', [
		copy, picture('cover', '青山环抱的临水小屋', 'lake', { flex: '5 1 0', minWidth: 0, minHeight: 260 })
	], { backgroundColor: '#f1f1e8', gap: 0 }, true);
}

export function section(id: string, title: string, children: DesignerNode[]) {
	const node = group(id, title, children, { paddingBlock: 'clamp(28px, 4vw, 56px)', gap: 24 });
	node.props!.className = 'site-section';
	return node;
}

const projects = [
	['court', '桂雨庭', '杭州  /  私家庭院', '保留院中的老桂树，沿着树影布置回廊与天井。'],
	['bridge', '镜湖桥', '绍兴  /  公共景观', '一座低矮的步桥，让水乡两岸的街巷重新相连。'],
	['forest', '杉间小径', '安吉  /  林地步道', '木栈道随山势缓缓升高，绕过每一株水杉。']
] as const;

function gallery() {
	const cards = projects.map(([id, name, location]) => group(id, name, [
		picture(id + '-image', name, id),
		text(id + '-title', '作品名称', name, { ...heading, fontSize: 22 }, 'h3'),
		text(id + '-caption', '项目类别', location, { fontSize: 13 })
	], { flex: '1 1 0', gap: 8, minWidth: 0 }));
	return section('portfolio', '作品图集', [
		text('gallery-title', '区块标题', '精选作品', heading, 'h2'),
		group('cards', '作品排列', cards, { gap: 20 }, true)
	]);
}

/** Generic landing sections are ordinary editable layers. No image or copy from the reference site is bundled. */
export const landingSections = {
	banner: '渐变首屏', services: '错位服务卡', slider: '图片轮播', pricing: '三档报价'
} as const;

export const gradients = {
	青柠: 'linear-gradient(235deg, #48d6f2, #84fc6a)',
	日落: 'linear-gradient(125deg, #ffdb92, #ff9990)',
	雾蓝: 'linear-gradient(130deg, #c7defe, #dabffa)',
	薄荷: 'linear-gradient(180deg, #ecfcf2, #ffffff)'
};

/** Preserve the same data-free structure across devices. Only styles change at smaller widths. */
export function landingSection(kind: keyof typeof landingSections, destination: string): DesignerNode {
	const padding = 'clamp(36px, 6vw, 100px) max(5%, (100% - 1240px) / 2)';
	const title = { fontSize: 'clamp(26px, 3vw, 42px)', fontWeight: 800, lineHeight: 1.25, color: '#182238' };
	const surface = { padding: 'clamp(20px, 3vw, 44px)', backgroundColor: '#ffffff', borderRadius: 20, boxShadow: '0 8px 36px #22384814', gap: 18 };
	const label = landingSections[kind];
	if (kind === 'banner') {
		const hero = feature(destination);
		hero.title = label;
		hero.style = { padding, alignItems: 'center', gap: 32, backgroundImage: gradients.青柠 };
		const [copy, art] = hero.children!;
		copy.style = { width: '46%', gap: 22, alignItems: 'start' };
		art.style = { width: '48%', aspectRatio: '4 / 3', borderRadius: '55% 42% 60% 36%' };
		copy.breakpoints = art.breakpoints = { mobile: { width: '100%' } };
		return hero;
	}
	if (kind === 'slider') {
		const photos = projects.map(([id, name]) => {
			const image = picture(id, name, id, { flex: '0 0 calc((100% - 20px) / 2)', aspectRatio: '16 / 10', scrollSnapAlign: 'start', borderRadius: 18 });
			image.breakpoints = { mobile: { flex: '0 0 100%' } };
			return image;
		});
		const track = group('track', '作品照片', photos, {
			gap: 20, flexDirection: 'row', overflowX: 'auto', scrollSnapType: 'x mandatory', scrollbarWidth: 'none'
		}, true);
		track.breakpoints = { mobile: { flexDirection: 'row' } };
		const arrows = ['previous', 'next'].map((action, index) => ({
			id: action, componentName: 'Button', title: index ? '下一项' : '上一项',
			props: { children: index ? '→' : '←', 'data-section-action': action + ':' + track.id },
			style: { width: 44, height: 44, padding: 0, borderRadius: '50%', backgroundColor: '#182238', color: '#ffffff' }
		}));
		const controls = group('controls', '轮播标题栏', [
			text('title', '标题', '近期作品', { ...title, flex: 1 }, 'h2'), ...arrows
		], { gap: 12, alignItems: 'center', flexDirection: 'row' });
		return group(kind, label, [controls, track], { padding, gap: 32 });
	}
	if (kind === 'pricing') {
		const cards = ['基础版', '专业版', '团队版'].map((name, index) => group('plan' + index, name, [
			text('name' + index, '套餐名称', name, { fontSize: 22, fontWeight: 700 }),
			text('price' + index, '价格', ['¥ 29', '¥ 59', '¥ 99'][index] + ' / 月', title),
			text('benefits' + index, '套餐权益', ['个人项目\n5 GB 存储\n邮件支持', '不限项目\n50 GB 存储\n优先支持', '团队协作\n500 GB 存储\n专属顾问'][index], { lineHeight: 2.3 }),
			button('buy' + index, '了解详情', destination)
		], { ...surface, ...(index === 1 && { backgroundImage: gradients.青柠 }), flex: '1 1 0' }));
		return group(kind, label, [
			text('title', '标题', '选择适合你的方案', { ...title, textAlign: 'center' }, 'h2'),
			group('plans', '套餐', cards, { gap: 24 }, true)
		], { padding, gap: 40 });
	}
	const cards = ['品牌策略', '界面设计', '内容传播'].map((name, index) => {
		const card = group('service' + index, name, [
			text('number' + index, '序号', '0' + (index + 1), { color: '#098365', fontWeight: 700 }),
			text('name' + index, '服务名称', name, { ...title, fontSize: 22 }, 'h3'),
			text('summary' + index, '说明', ['了解受众与市场，明确品牌定位。', '让复杂的操作变得清晰自然。', '用图文与影像讲述品牌故事。'][index], { fontSize: 16 })
		], { ...surface, ...(index === 0 && { gridRow: 'span 2', alignSelf: 'center' }) });
		card.breakpoints = { mobile: { gridRow: 'auto' } };
		return card;
	});
	const grid = group('cards', '服务项', cards, { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 24, flex: '3 1 0' });
	grid.breakpoints = { mobile: { gridTemplateColumns: '1fr' } };
	return group(kind, label, [
		text('title', '标题', '从策略到交付，\n让好想法落地。', { ...title, flex: '2 1 0', alignSelf: 'center' }, 'h2'), grid
	], { padding, gap: 36, backgroundImage: gradients.薄荷 }, true);
}

/** Presets are inert schema fragments. The inspector assigns fresh descendant IDs on each insertion. */
export function siteBlock(kind: 'feature' | 'gallery' | 'heading' | 'paragraph' | 'button' | 'image' | 'group', destination: string) {
	switch (kind) {
		case 'feature': return feature(destination);
		case 'gallery': return gallery();
		case 'heading': return text('heading', '标题', '标题', heading, 'h2');
		case 'paragraph': return text('paragraph', '正文', '输入正文内容', { fontSize: 16 });
		case 'button': return button('button', '了解更多', destination);
		case 'image': return picture('photo', '湖畔小屋', 'lake', { aspectRatio: '16 / 9' });
		case 'group': return group('container', '容器', [], { padding: 24, minHeight: 80 });
	}
}

export const collectionViews = { cards: '数据卡片', table: '数据表格', metric: '统计指标', chart: '聚合图表', board: '分组看板', shop: '商品橱窗' } as const;
type View = keyof typeof collectionViews;

/** Column overrides belong to their source field, including a null reset on a smaller device. */
export function* tableColumnStyles(node: DesignerNode) {
	const styles: (Record<string, string | number | null | undefined> | undefined)[] = [
		node.style, node.breakpoints?.tablet, node.breakpoints?.mobile
	];
	for (const style of styles) {
		if (!style) { continue; }
		for (const key of Object.keys(style)) {
			const column = /^(?<prefix>--table-(?:width|align)-)(?<field>.+)$/.exec(key)?.groups;
			if (column) { yield { style, key, prefix: column.prefix, field: column.field }; }
		}
	}
}

function collectionProps(view: View, table: Table, groupId = table.fields[0].id) {
	if (view === 'shop' && !table.catalog) { throw new Error('商品橱窗只能绑定商品表'); }
	return {
		'data-collection': table.id, 'data-view': view,
		...(view === 'board' || view === 'chart' ? { 'data-group': groupId } : {}),
		...(view === 'chart' ? { 'data-operation': 'count', 'data-chart': 'bars' } : {})
	};
}

/** Keep the field reference separate from static copy so text edits cannot overwrite a binding. */
export function cardField(field: Field, showLabel = true): DesignerNode {
	return {
		id: crypto.randomUUID(), title: field.label, componentName: 'Text',
		props: { as: 'div', 'data-field': field.id, 'data-label': showLabel },
		style: { lineHeight: 1.6, whiteSpace: 'pre-line', color: '#405852' }
	};
}

/** The detail action resolves the row at click time. It never stores an example record ID. */
export function cardDetail(): DesignerNode {
	return {
		id: crypto.randomUUID(), title: '查看详情', componentName: 'Button',
		props: { children: '查看详情', 'data-detail': true },
		style: { backgroundColor: 'var(--site-accent)', color: '#ffffff', borderRadius: 8, marginTop: 'auto' }
	};
}

/** Creation picks a fixed table. An edit always follows the current card, including after rebinding. */
export function recordFormButton(target: Table | 'edit', id: string = crypto.randomUUID()): DesignerNode {
	const title = target === 'edit' ? '编辑记录' : '新增' + target.name;
	return {
		id, title, componentName: 'Button',
		props: target === 'edit' ? { children: title, 'data-edit': true, variant: 'outline' }
			: { children: title, 'data-create': target.id },
		style: target === 'edit' ? { borderRadius: 8 } : { backgroundColor: 'var(--site-accent)', color: '#ffffff', borderRadius: 8 }
	};
}

/** Seed an independent item layout once. Later table or admin list changes must not expose new fields. */
function cardContents(table: Table, fieldIds: string[] = table.fields.map(field => field.id)): DesignerNode[] {
	const contents = fieldIds.map((id, index) => {
		const item = cardField(fieldFor(table, id), index !== 0);
		if (!index) {
			item.style = { ...item.style, color: '#173e37', fontWeight: 600, fontSize: 18 };
		}
		return item;
	});
	contents.push(cardDetail());
	return contents;
}

/** An action binds to the surrounding product. Neither the row ID nor pricing belongs to a design. */
export function shopAction(action: 'cart' | 'favorite'): DesignerNode {
	const title = action === 'cart' ? '加入购物车' : '收藏';
	return {
		id: crypto.randomUUID(), title, componentName: 'Button',
		props: { children: title, 'data-shop-action': action, variant: action === 'cart' ? 'default' : 'outline' },
		style: { borderRadius: 8, flex: '1 1 auto' }
	};
}

/** Only seed named catalog fields. Adding a column to an admin list never publishes it in the storefront. */
function productContents(table: Table, fieldIds?: string[]): DesignerNode[] {
	const { nameField, priceField, stockField } = table.catalog!;
	const fields = (fieldIds ?? [nameField, priceField, stockField]).map(id => {
		const node = cardField(fieldFor(table, id), id === stockField);
		if (id === nameField) {
			node.props!['data-detail'] = true;
			node.style = { ...node.style, fontWeight: 600, fontSize: 18, color: 'var(--site-accent)' };
		} else if (id === priceField) {
			node.style = { ...node.style, fontWeight: 600, fontSize: 20, color: 'var(--site-accent)', marginTop: 'auto' };
		}
		return node;
	});
	const actions = group(crypto.randomUUID(), '商品操作', [shopAction('cart'), shopAction('favorite')], {
		gap: 8, flexWrap: 'wrap'
	}, true);
	return [...fields, actions];
}

/** Cards and storefronts repeat a user-authored child tree. Other views own their entire result area. */
function collectionContents(view: View, table: Table, fieldIds?: string[]) {
	if (view === 'cards') { return cardContents(table, fieldIds); }
	if (view === 'shop') { return productContents(table, fieldIds); }
	return [];
}

/** Validate the catalog before reading the configured product fields. */
export function collectionBlock(view: View, table: Table, groupId?: string, fieldIds?: string[]): DesignerNode {
	const props = collectionProps(view, table, groupId);
	const children = collectionContents(view, table, fieldIds);
	const node = section('collection-' + view, collectionViews[view], children);
	node.props = { ...node.props, ...props };
	return node;
}

/** Report each field occurrence in layout order. Its container path distinguishes repeated bindings in the dialog. */
export function cardBindings(card: DesignerNode, source: Table) {
	const view = card.props?.['data-view'];
	if ((view !== 'cards' && view !== 'shop') || card.props!['data-collection'] !== source.id) {
		throw new Error('请检查数据卡片的当前来源');
	}
	const bindings: { node: DesignerNode; field: Field; path: string[] }[] = [];
	function collect(node: DesignerNode, path: string[]) {
		const id = node.props?.['data-field'];
		if (typeof id === 'string') {
			bindings.push({ node, field: fieldFor(source, id), path });
		}
		node.children?.forEach(child => collect(child, [...path, node.title || node.componentName]));
	}
	card.children?.forEach(child => collect(child, []));
	return bindings;
}

/** Remap by node ID in one edit. Detail and edit actions resolve their row from the enclosing card. */
export function changeCardSource(page: PageSchema, id: string, source: Table, target: Table, mapping: ReadonlyMap<string, string>) {
	const next = structuredClone(page);
	const card = findNode(id, next.components);
	if (!card) { throw new Error('请选择数据卡片'); }
	const bindings = cardBindings(card, source);
	const view = card.props!['data-view'] === 'shop' ? 'shop' : 'cards';
	if (view === 'shop' && !target.catalog) { throw new Error('商品橱窗只能绑定商品表'); }
	for (const { node, field } of bindings) {
		const targetId = mapping.get(node.id);
		if (!targetId) { throw new Error('请为「' + (node.title || field.label) + '」选择新字段'); }
		const replacement = fieldFor(target, targetId);
		if (node.title === field.label) { node.title = replacement.label; }
		node.props!['data-field'] = replacement.id;
	}
	if (mapping.size !== bindings.length) { throw new Error('字段映射包含卡片以外的内容'); }
	// Starter lists include the source in their default layer name. Preserve user-defined names.
	if (card.title === source.name + ' · ' + collectionViews[view]) {
		card.title = target.name + ' · ' + collectionViews[view];
	}
	card.props!['data-collection'] = target.id;
	next.meta.updatedAt = new Date().toISOString();
	return validatePage(next);
}

/** Explicit regeneration rebuilds the item layout even when both tables use the same field IDs. */
export function bindCollection(page: PageSchema, id: string, view: View, table: Table, groupId?: string, fieldIds?: string[]) {
	const next = structuredClone(page);
	const node = findNode(id, next.components);
	if (!node?.props?.['data-collection']) { throw new Error('请选择数据区块'); }
	const props = collectionProps(view, table, groupId);
	if (view !== 'shop') { delete node.props['data-favorites']; }
	if (view !== 'cards' && view !== 'shop') { delete node.props['data-columns']; }
	if (node.props['data-view'] === 'table' && (view !== 'table' || node.props['data-collection'] !== table.id)) {
		for (const { style, key } of tableColumnStyles(node)) { delete style[key]; }
	}
	if (node.props['data-view'] !== view || node.props['data-collection'] !== table.id || fieldIds !== undefined) {
		node.children = collectionContents(view, table, fieldIds);
	}
	for (const key of ['data-group', 'data-drill', 'data-measure', 'data-operation', 'data-chart']) { delete node.props[key]; }
	Object.assign(node.props, props);
	node.title = collectionViews[view];
	next.meta.updatedAt = new Date().toISOString();
	return validatePage(next);
}

export function sitePage(id: string, name: string, children: DesignerNode[]): PageSchema {
	return {
		meta: { id, name, version: '1.0.0' }, variables: [], dataSources: [],
		components: [group('root', '页面', children, { gap: 0, minHeight: 280 })]
	};
}

export function blankSitePage(name: string, id = 'page_' + crypto.randomUUID()): PageSchema {
	const page = sitePage(id, name, []);
	const content = page.components[0];
	content.props!.className = 'site-section';
	content.style = { minHeight: 280, gap: 20, paddingBlock: 32 };
	return page;
}

/** The page already supplies the responsive margins, so the list only needs its own content. */
export function cardPage(name: string, table: Table, fields: string[], id?: string): PageSchema {
	const page = blankSitePage(name, id);
	const list = collectionBlock('cards', table, undefined, fields);
	delete list.props!.className;
	list.style = {};
	page.components[0].children = [list];
	return page;
}

/** Template navigation uses persistent page IDs so renaming a page keeps existing links intact. */
export function portalTemplate(): Site {
	const home = sitePage('home', '首页', [feature('work'), gallery()]);
	const work = sitePage('work', '作品', [
		section('collection', '作品介绍', [
			text('title', '主标题', '作品选集', heading, 'h1'),
			...projects.map(([id, name, location, body]) => group(id, name, [
				picture(id + '-image', name, id, { flex: '1 1 0', minWidth: 0 }),
				group(id + '-story', '作品介绍', [
					text(id + '-caption', '项目类别', location, { fontSize: 13 }),
					text(id + '-title', '作品名称', name, heading, 'h2'),
					text(id + '-body', '项目简介', body, { fontSize: 15 })
				], { flex: '1 1 0', minWidth: 0, padding: 'clamp(18px, 4vw, 54px)', justifyContent: 'center' })
			], { backgroundColor: '#f4f3ed', gap: 0 }, true)),
			button('about-us', '了解工作室  →', 'about')
		])
	]);
	const about = sitePage('about', '关于', [
		section('studio', '工作室介绍', [
			text('title', '主标题', '关于山岚', heading, 'h1'),
			text('description', '简介', '山岚是一家坐落于杭州的景观与建筑设计工作室。我们走访村落和山野，为不同的场地寻找适宜的建造方式。', { fontSize: 17, maxWidth: 680 }),
			picture('panorama', '湖畔山居', 'lake', { aspectRatio: '16 / 7' }),
			button('go-home', '返回首页', 'home')
		])
	]);
	return { pages: [home, work, about], accent: '#1f5c52', footer: '山岚设计   /   让生活与山水相遇' };
}
