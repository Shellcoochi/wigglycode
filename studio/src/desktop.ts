/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { emptyApp, validateApplication } from './application';
import { snapshot } from './applicationProject';
import { Delivery } from './delivery';
import { ModelSettings, type ModelCommand } from './modelSettings';
import { proposePage } from './pageAI';
import { validatePage, type PageSchema } from './pageModel';
import type { HostMessage, StudioMessage, TerminalCommand } from './protocol';
import type { TargetInput } from './publish';
import { SourceEditor, type CodeCommand } from './sourceEditor';
import { writeStarter } from './start';
import { Studio } from './studio';
import { ProjectTerminals } from './terminal';
import { Workspace } from './workspace';

const assets = app.getAppPath();
const entry = join(assets, 'webview-dist', 'studio.html');
const cancel = () => new DOMException('已取消', 'AbortError');

/** Use the system terminal for an explicit user gesture. Project names never enter shell source. */
async function openTerminal(root: string) {
	const [program, ...args] = process.platform === 'darwin' ? ['/usr/bin/open', '-a', 'Terminal', root]
		: process.platform === 'win32' ? ['wt.exe', '-d', root] : ['x-terminal-emulator'];
	await new Promise<void>((resolve, reject) => {
		const child = spawn(program, args, { cwd: root, stdio: 'ignore', detached: true });
		child.once('error', reject);
		child.once('spawn', () => { child.unref(); resolve(); });
	});
}

/** Keep the application menu independent from the current project and its renderer. */
function menu() {
	const isMac = process.platform === 'darwin';
	const items: Electron.MenuItemConstructorOptions[] = [
		{ label: '编辑', submenu: [
			{ label: '撤销', role: 'undo' }, { label: '重做', role: 'redo' }, { type: 'separator' },
			{ label: '剪切', role: 'cut' }, { label: '复制', role: 'copy' }, { label: '粘贴', role: 'paste' }, { label: '全选', role: 'selectAll' }
		] },
		{ label: '视图', submenu: [
			{ label: '放大', role: 'zoomIn' }, { label: '缩小', role: 'zoomOut' },
			{ label: '实际大小', role: 'resetZoom' }, { label: '全屏', role: 'togglefullscreen' }
		] },
		{ label: '窗口', submenu: [
			{ label: '最小化', role: 'minimize' }, { label: '关闭窗口', role: 'close' }
		] }
	];
	if (isMac) {
		items.unshift({ label: 'WigglyCode', submenu: [
			{ label: '关于 WigglyCode', role: 'about' }, { type: 'separator' },
			{ label: '隐藏 WigglyCode', role: 'hide' }, { label: '退出 WigglyCode', role: 'quit' }
		] });
	}
	Menu.setApplicationMenu(Menu.buildFromTemplate(items));
}

/** Exactly one window owns the live project. Opening the gallery keeps its session and history. */
function launch() {
	if (app.isPackaged) {
		process.env.PATH = [join(process.resourcesPath, 'tools'), process.env.PATH].join(delimiter);
	}
	menu();
	session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	session.defaultSession.setPermissionCheckHandler(() => false);
	const win = new BrowserWindow({
		title: 'WigglyCode', width: 1440, height: 920, minWidth: 1000, minHeight: 680,
		show: false, backgroundColor: '#f5f7fb', autoHideMenuBar: true,
		webPreferences: { preload: join(assets, 'dist', 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false }
	});
	const contents = win.webContents;
	let terminals: ProjectTerminals | undefined;
	const closeTerminals = () => { terminals?.dispose(); terminals = undefined; };
	contents.on('did-start-navigation', event => {
		if (event.isMainFrame && !event.isSameDocument) { closeTerminals(); }
	});
	contents.on('render-process-gone', closeTerminals);
	contents.on('destroyed', closeTerminals);
	contents.setWindowOpenHandler(() => ({ action: 'deny' }));
	contents.on('will-navigate', event => event.preventDefault());
	contents.on('will-attach-webview', event => event.preventDefault());
	contents.on('page-title-updated', event => event.preventDefault());
	win.once('ready-to-show', () => win.show());
	const userData = app.getPath('userData');
	const models = new ModelSettings(userData, safeStorage);
	const log = (line: string) => console.info(line);
	const runtime = new Delivery('node', log);
	let current: Studio | undefined;
	let home = true;
	let navigating = false;
	let closing = false;
	let editorDirty = false;
	let pageRequest: AbortController | undefined;
	let targetReply: ((input?: TargetInput) => void) | undefined;
	const post = (event: HostMessage) => contents.send('update', event);

	function report(error: Error) {
		if (closing || error.name === 'AbortError') { return; }
		if (home) { dialog.showErrorBox('无法打开应用', error.message); }
		else { post({ command: 'status', payload: { kind: 'error', message: error.message } }); }
	}

	async function confirm(message: string, button: string, detail: string) {
		const result = await dialog.showMessageBox(win, {
			type: 'warning', message, detail, buttons: ['取消', button], cancelId: 0, defaultId: 0
		});
		if (result.response !== 1) { throw cancel(); }
	}

	async function selectDirectory(title: string) {
		const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
		return result.canceled ? undefined : result.filePaths[0];
	}

	async function show(homePage: boolean) {
		closeTerminals();
		home = homePage;
		win.setTitle(home ? 'WigglyCode' : current!.workspace.project.app.name + ' — WigglyCode');
		await win.loadFile(entry, { query: { view: home ? 'home' : 'design', back: current ? '1' : '0' } });
	}

	/** Trust applies to this open session only. Browsing, importing and drawing never execute a local hook. */
	async function open(starter?: unknown) {
		const root = await selectDirectory(starter ? '选择新应用的保存目录' : '打开 WigglyCode 工程目录');
		if (!root) { return; }
		if (starter) { await writeStarter(root, validateApplication(starter)); }
		const workspace = new Workspace(root, await snapshot(root), userData);
		let trusted = false;
		const studio = new Studio(workspace, {
			assets, models, userData, runtime, log, post, confirm,
			openUrl: url => shell.openExternal(url),
			async trustProject() {
				if (!trusted) {
					await confirm('信任这个工程中的代码？', '信任并继续', root + '\n运行和调试可以在本机执行工程中的自定义模块。集成终端可在此目录执行本机命令。');
					trusted = true;
				}
			},
			async importFile() {
				const file = await dialog.showOpenDialog(win, {
					title: '导入设计包', properties: ['openFile'], filters: [{ name: 'WigglyCode', extensions: ['json'] }]
				});
				if (file.canceled) { throw cancel(); }
				return readFile(file.filePaths[0], 'utf8');
			},
			async exportFile(extension, bytes, check) {
				const output = await dialog.showSaveDialog(win, {
					defaultPath: basename(root) + (extension === 'json' ? '.wiggly.json' : '.zip'),
					filters: [{ name: 'WigglyCode', extensions: [extension] }]
				});
				if (output.canceled) { throw cancel(); }
				check();
				await writeFile(output.filePath, bytes);
				return output.filePath;
			},
			configureTarget(target) {
				return new Promise<TargetInput>((resolve, reject) => {
					targetReply = value => {
						targetReply = undefined;
						if (value) { resolve(value); } else { reject(cancel()); }
					};
					post({ command: 'target', payload: target });
				});
			}
		});
		if (current) { await runtime.stop(); }
		current = studio;
		await show(false);
	}

	function project() {
		if (!current || home || closing) { throw new Error('请先打开应用'); }
		return current;
	}

	async function receive(message: StudioMessage) {
		const { command, payload } = message;
		if (command === 'ready') {
			if (home) { return post({ command: 'document', payload: { app: emptyApp(), version: 1 } }); }
			return project().receive(message);
		}
		if (navigating || closing) { return; }
		if (command === 'showHome' || command === 'openProject' || command === 'createProject' || command === 'closeHome') {
			if (current?.active || editorDirty) { throw new Error('请先完成当前编辑'); }
			navigating = true;
			try {
				if (command === 'showHome') { return await show(true); }
				if (!home) { throw new Error('请从首页打开应用'); }
				if (command === 'closeHome') { if (current) { await show(false); } return; }
				return await open(command === 'createProject' ? validateApplication(payload?.app) : undefined);
			} finally { navigating = false; }
		}
		if (home && command === 'draft') { return; }
		return project().receive(message);
	}

	// Only the primary frame loaded from the packaged entry may call a native operation.
	function authorize(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
		const frame = event.senderFrame;
		if (!frame || event.sender !== contents || frame !== contents.mainFrame ||
			frame.url.split('?')[0] !== pathToFileURL(entry).href) {
			throw new Error('拒绝来自其他页面的请求');
		}
	}
	const listen = <T>(name: string, listener: (value: T) => void) => {
		ipcMain.on(name, (event, value: T) => {
			try { authorize(event); listener(value); }
			catch (error) { report(error); }
		});
	};
	const handle = <A extends unknown[], R>(name: string, listener: (...args: A) => R) => {
		ipcMain.handle(name, (event, ...args: A) => { authorize(event); return listener(...args); });
	};
	listen('studio', (message: StudioMessage) => { void receive(message).catch(report); });
	listen('target', (target?: TargetInput) => targetReply?.(target));
	listen('editorDirty', (dirty: boolean) => { editorDirty = dirty; });
	listen('cancelPageProposal', () => pageRequest?.abort());
	handle('model', (command: ModelCommand) => models.configure(command));
	handle('selectDirectory', () => selectDirectory('选择部署目录'));
	handle('savePage', (page: PageSchema, version: number) => project().savePage(validatePage(page), version));
	handle('pageProposal', async (page: PageSchema, instruction: string) => {
		const studio = project();
		if (pageRequest) { throw new Error('已有表单生成请求正在执行'); }
		const request = pageRequest = new AbortController();
		try {
			const operations = await proposePage(validatePage(page), instruction, models.createSession(request.signal));
			studio.workspace.project.check();
			return operations;
		} finally { pageRequest = undefined; }
	});
	handle('code', (command: CodeCommand) => new SourceEditor(project().workspace.root, assets).handle(command));
	handle('revealProject', async () => {
		const error = await shell.openPath(project().workspace.root);
		if (error) { throw new Error(error); }
	});
	handle('terminal', async (command: TerminalCommand) => {
		const owner = project();
		if (command.action === 'open') {
			await owner.trustTerminal();
			if (project() !== owner) { throw new Error('工程已切换'); }
			terminals ??= new ProjectTerminals(owner.workspace.root, event => contents.send('terminalData', event));
		}
		terminals?.handle(command);
	});
	handle('openTerminal', () => openTerminal(project().workspace.root));

	win.on('focus', () => {
		if (!home && !navigating && !editorDirty && !closing) { void current?.refresh().catch(report); }
	});
	win.on('close', event => {
		event.preventDefault();
		if (closing) { return; }
		if (current?.active || navigating) {
			targetReply?.();
			current?.cancel();
			dialog.showMessageBoxSync(win, { message: '正在结束当前操作，请完成后再关闭工作台。' });
			return;
		}
		if (editorDirty && dialog.showMessageBoxSync(win, {
			type: 'warning', message: '放弃尚未保存的编辑？', buttons: ['继续编辑', '放弃并退出'], defaultId: 0, cancelId: 0
		}) !== 1) { return; }
		closing = true;
		closeTerminals();
		pageRequest?.abort();
		void models.configure({ action: 'cancel' });
		// Development servers belong to the window. Deployed releases have their own lifecycle.
		void runtime.stop().then(() => win.destroy(), error => { closing = false; report(error); });
	});
	void show(true).catch(report);
}

app.setName('WigglyCode');
if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	app.on('second-instance', () => {
		const win = BrowserWindow.getAllWindows()[0];
		if (win?.isMinimized()) { win.restore(); }
		win?.focus();
	});
	app.on('window-all-closed', () => app.quit());
	void app.whenReady().then(launch);
}
