/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// This opt-in Chromium regression runs against a disposable standalone HTML, never a user's open tab.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildStandalone } from '../../scripts/standalone.mjs';
import { emptyApp } from '../../out/application.js';
import { exportDesign, materialize } from '../../out/forms.js';
import { sitePage, text } from '../../out/site.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const dir = await mkdtemp(join(tmpdir(), 'wiggly-web-'));
console.log(dir);
const app = emptyApp();
app.name = '工作区回归';
const sheet = sitePage('sheet', '画布', [
	text('a', '测试标题', '移动这一层', { position: 'absolute', left: 60, top: 80, height: 48, width: 120, backgroundColor: '#b4ddff' }),
	text('b', '对齐基准', '对齐基准', { position: 'absolute', left: 440, top: 240, height: 48, width: 120, backgroundColor: '#ffcba0' })
]);
sheet.components[0].style = { position: 'relative', minHeight: 600 };
app.site = { pages: [sheet], accent: '#136e65', footer: '' };
const archive = exportDesign(materialize(app), []);
const file = join(dir, 'workspace.html');
buildStandalone(file, archive);
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.setDefaultTimeout(4000);
const button = name => page.getByRole('button', { name, exact: true });
const image = name => page.screenshot({ path: join(dir, name + '.png') });
const center = async locator => {
	await locator.waitFor({ state: 'visible' });
	const rect = await locator.boundingBox();
	return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};
/** Send actual browser input including the intermediate moves that cross the iframe boundary. */
async function drag(from, to, during) {
	await page.mouse.move(from.x, from.y);
	await page.mouse.down();
	await page.mouse.move(to.x, to.y, { steps: 16 });
	if (during) { await during(); }
	await page.mouse.up();
}
try {
	await page.goto(pathToFileURL(file).href);
	const grip = page.locator('.page-inspector .dock-grip');
	await drag(await center(grip), { x: 830, y: 240 });
	assert.equal(await page.locator('.page-inspector').getAttribute('data-dock'), 'float');
	const floating = page.locator('.page-inspector');
	const corner = floating.locator('.float-corner');
	const startSize = await floating.boundingBox();
	const end = await center(corner);
	await drag(end, { x: end.x + 70, y: end.y - 80 });
	const size = await floating.boundingBox();
	assert.ok(Math.abs(size.width - startSize.width - 70) < 2 && Math.abs(size.height - startSize.height + 80) < 2);
	await button('折叠属性栏').click();
	await page.reload();
	await button('展开属性栏').waitFor();
	assert.equal((await floating.boundingBox()).height, 28);
	await button('展开属性栏').click();
	assert.deepEqual(await floating.boundingBox(), size);
	await image('floating');
	await drag(await center(grip), { x: 78, y: 240 });
	assert.equal(await page.locator('.page-inspector').getAttribute('data-dock'), 'left');
	await button('属性栏停靠右侧').click();
	console.log('PASS float and redock');
	const tab = key => page.locator('[data-pane="' + key + '"]');
	const inspector = page.locator('.page-inspector');
	await drag(await center(tab('layers')), await center(grip), () => image('group-target'));
	await inspector.locator('[data-pane="layers"]').waitFor();
	await drag(await center(tab('components')), await center(grip));
	await inspector.locator('[data-pane="components"]').waitFor();
	await image('merged');
	await drag(await center(tab('components')), { x: 660, y: 360 });
	await page.locator('[data-dock="float"] [data-pane="components"]').waitFor();
	await drag(await center(tab('components')), { x: 140, y: 810 });
	await page.locator('[data-dock="left"] [data-pane="components"]').waitFor();
	const divider = page.locator('[data-dock="left"] > .divider-bottom');
	const initial = await center(divider);
	await drag(initial, { x: initial.x, y: initial.y - 64 });
	const resized = await center(divider);
	assert.ok(Math.abs(initial.y - resized.y - 64) <= 1);
	await image('split');
	console.log('PASS merge, tear off and split');
	await tab('layers').click();
	await button('锁定 · 对齐基准').click();
	await button('工作区').click();
	await page.getByRole('textbox', { name: '布局名称' }).fill('对齐');
	await button('保存为新布局').click();
	await button('显示标尺与参考线').click();
	await page.getByRole('combobox', { name: '画布缩放' }).selectOption('0.75');
	const frame = page.frameLocator('.artboard iframe');
	const layer = frame.locator('[data-renderer-id="a"]');
	const first = await layer.boundingBox();
	const artboard = await page.locator('.artboard').boundingBox();
	const ruler = await center(page.locator('.measure-x'));
	const lineX = Math.round(artboard.x + 350 * .75);
	await drag(ruler, { x: lineX, y: ruler.y + 120 });
	const guide = page.locator('.reference-x');
	await guide.waitFor();
	assert.ok(Math.abs(Number(await guide.innerText()) - 350) <= 1);
	const other = join(dir, 'other.html');
	buildStandalone(other, archive);
	await page.goto(pathToFileURL(other).href);
	await button('显示标尺与参考线').waitFor();
	await tab('layers').click();
	await button('锁定 · 对齐基准').waitFor();
	await button('显示标尺与参考线').click();
	assert.equal(await guide.count(), 0);
	await page.goto(pathToFileURL(file).href);
	await page.reload();
	assert.ok(Math.abs((await center(divider)).y - resized.y) <= 1);
	console.log('PASS split resize and separate workspaces');
	await button('解锁 · 对齐基准').waitFor();
	await page.locator('[data-dock="left"] [data-pane="components"]').waitFor();
	await guide.waitFor();
	console.log('PASS ruler drag, refresh, lock, zoom and project layout');
	await button('工作区').click();
	await button('恢复默认').click();
	await button('工作区').click();
	await button('应用').click();
	await button('显示标尺与参考线').click();
	await page.getByRole('combobox', { name: '画布缩放' }).selectOption('0.75');
	await guide.waitFor();
	await button('解锁 · 对齐基准').waitFor();
	await layer.click();
	await frame.locator('.layout-handles').waitFor();
	const line = await guide.boundingBox();
	const box = await layer.boundingBox();
	const from = await center(layer);
	const to = { x: from.x + line.x - box.x - 2, y: from.y };
	await drag(from, to, () => image('snapping'));
	const snapped = await layer.boundingBox();
	console.log({ line: line.x, snapped: snapped.x, start: first.x });
	assert.ok(Math.abs(snapped.x - line.x) <= 1);
	await button('撤销').click();
	await page.keyboard.down('Alt');
	await drag(await center(layer), to);
	await page.keyboard.up('Alt');
	const bypass = await layer.boundingBox();
	console.log({ alt: bypass.x });
	assert.ok(Math.abs(bypass.x - line.x) > 1);
	await button('撤销').click();
	await image('restored');
	console.log('PASS real pointer snapping, Alt bypass and undo');
	await button('输出').click();
	const dock = page.locator('.studio-dock');
	await drag(await center(dock.getByRole('button', { name: '输出', exact: true })), await center(grip));
	await inspector.locator('[data-pane="output"]').waitFor();
	await dock.waitFor({ state: 'hidden' });
	await image('log');
	await button('组合面板 · 属性栏').click();
	await page.getByRole('combobox', { name: '目标位置' }).selectOption('console');
	await button('移动面板').click();
	await button('输出').click();
	await dock.waitFor({ state: 'visible' });
	console.log('PASS drag output from global dock and return');
	const download = page.waitForEvent('download');
	await button('导出设计包').click();
	const exported = join(dir, 'renamed.json');
	await (await download).saveAs(exported);
	async function openArchive() {
		const chooser = page.waitForEvent('filechooser');
		await button('打开').click();
		await (await chooser).setFiles(exported);
	}
	await page.goto(pathToFileURL(other).href);
	await openArchive();
	await guide.waitFor();
	await tab('layers').click();
	await button('解锁 · 对齐基准').waitFor();
	await writeFile(exported, JSON.stringify(archive).replace('移动这一层', '不同工程'));
	await openArchive();
	await frame.getByText('不同工程').waitFor();
	await tab('layers').click();
	await button('锁定 · 对齐基准').waitFor();
	assert.equal(await guide.count(), 0);
	console.log('PASS local workspace follows renamed export, same-name different package isolated');
	const canvas = await page.locator('.canvas-area').boundingBox();
	await drag(await center(tab('components')), { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height - 12 });
	await page.locator('[data-dock="bottom"] [data-pane="components"]').waitFor();
	const bottom = page.locator('[data-dock="bottom"]');
	const boundary = await center(page.getByRole('separator', { name: '调整画布下方高度' }));
	await drag(boundary, { x: boundary.x, y: boundary.y - 160 });
	const cell = await bottom.boundingBox();
	assert.ok(Math.abs(cell.y - boundary.y + 160) <= 2);
	await drag(await center(tab('layers')), { x: cell.x + 200, y: cell.y + cell.height - 28 }, () => image('nested-target'));
	assert.equal(await bottom.count(), 2);
	await button('折叠组件面板').click();
	await page.reload();
	await openArchive();
	await button('展开组件面板').waitFor();
	assert.ok((await bottom.last().boundingBox()).height >= cell.height - 29);
	await button('展开组件面板').click();
	const remaining = await page.locator('.canvas-area').boundingBox();
	await drag(await center(tab('pages')), { x: remaining.x + remaining.width / 2, y: remaining.y + remaining.height - 10 });
	assert.equal(await bottom.count(), 3);
	const neighbour = await page.locator('.page-sidebar').boundingBox();
	const rowHandle = await center(bottom.locator('.divider-bottom'));
	await drag(rowHandle, { x: rowHandle.x, y: rowHandle.y - 18 });
	assert.deepEqual(await page.locator('.page-sidebar').boundingBox(), neighbour);
	assert.ok(Math.abs((await center(bottom.locator('.divider-bottom'))).y - rowHandle.y + 18) < 2);
	await image('bottom');
	for (const key of ['components', 'layers', 'pages']) {
		await drag(await center(tab(key)), await center(grip));
		await inspector.locator('[data-pane="' + key + '"]').waitFor();
	}
	for (const key of ['output', 'issues']) {
		await button(key === 'output' ? '输出' : '问题 0').click();
		await drag(await center(dock.getByRole('button', { name: key === 'output' ? '输出' : '问题', exact: true })), await center(grip));
		await inspector.locator('[data-pane="' + key + '"]').waitFor();
	}
	assert.equal(await inspector.locator('[data-pane]').count(), 6);
	await image('six');
	console.log('PASS bottom dock and six tabs');
	assert.deepEqual(errors, []);
} catch (error) {
	await image('failure');
	console.error(errors);
	throw error;
} finally {
	await browser.close();
}
