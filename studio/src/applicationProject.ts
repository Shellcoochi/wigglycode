/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { validateApplication } from './application';
import { checkBindings, formId, materialize, type Design, type Forms } from './forms';
import { parseValue, validatePage, type PageSchema } from './pageModel';
import { manifestSchema, projectFiles, type ProjectDocument } from './projectFiles';
import type { planImport } from './projectImport';

function pageFile(id: string): string {
	return 'pages/' + id + '.page.json';
}

/** Capture every design document before requesting AI changes, showing an import preview or building the app. */
export async function snapshot(root: string) {
	const { read, check, commit } = projectFiles(root);
	const manifest = await read('project.json', value => parseValue(manifestSchema, value));
	const app = await read('application.json', validateApplication);
	const pages = await Promise.all(manifest.pages.map(id => read(pageFile(id), value => {
		const page = validatePage(value);
		if (page.meta.id !== id) { throw new Error('文件名与 meta.id 不一致'); }
		return page;
	})));
	check();

	// Keep detached forms available when the user re-adds a removed table.
	const forms: Forms = Object.create(null);
	for (const page of pages) {
		const { id } = page.meta;
		if (id.startsWith('form_')) { forms[id.slice('form_'.length)] = page; }
	}

	/** Save or restore the same validated name in both documents without replacing the deployment identity. */
	async function commitDesign(documents: Map<string, ProjectDocument | undefined>, design: Design, order: string[]) {
		const application = validateApplication(design.app);
		documents.set('project.json', parseValue(manifestSchema, { ...manifest, name: application.name, pages: order }));
		documents.set('application.json', application);
		await commit(documents);
	}

	/** Retain unmodified pages, including any connection settings excluded from the imported archive. */
	async function save(design: Design, incoming?: ReturnType<typeof planImport>): Promise<void> {
		const documents = new Map<string, ProjectDocument | undefined>();
		const order = incoming ? [...incoming.order] : [...manifest.pages];
		for (const value of incoming ? incoming.changes : Object.values(design.forms)) {
			const page = validatePage(value);
			const id = page.meta.id;
			if (!incoming && !order.includes(id)) { order.push(id); }
			documents.set(pageFile(id), page);
		}
		await commitDesign(documents, design, order);
	}

	/** The canvas can change only the component tree of an existing page, never local connections. */
	async function savePage(value: PageSchema): Promise<void> {
		const page = pages.find(item => item.meta.id === value.meta.id);
		if (!page) { throw new Error('当前工程中没有该页面'); }
		const next = validatePage({
			...page, components: value.components, meta: { ...page.meta, updatedAt: value.meta.updatedAt }
		});
		const binding = app.pages.find(item => formId(item.tableId) === page.meta.id);
		if (binding) { checkBindings(next, binding.fields); }
		await commit(new Map([[pageFile(page.meta.id), next]]));
	}

	/** Undo and redo restore the captured page order, layouts and local data sources, never the deployment identity. */
	async function restore(design: Design, previous: PageSchema[]): Promise<void> {
		const documents = new Map<string, ProjectDocument | undefined>();
		const order = previous.map(page => page.meta.id);
		for (const id of manifest.pages) {
			if (!order.includes(id)) { documents.set(pageFile(id), undefined); }
		}
		for (const page of previous) { documents.set(pageFile(page.meta.id), validatePage(page)); }
		await commitDesign(documents, design, order);
	}

	return {
		projectId: manifest.id, app, forms, pages, check, save, savePage, restore,
		prepare: (input: unknown) => materialize(input, forms, app)
	};
}
