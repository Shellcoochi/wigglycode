/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Names match the masks bundled in glyph.css. Localized labels are also accepted in spreadsheet columns.
export const icons: Record<string, string> = {
	'building-2': '楼宇',
	'building': '大楼',
	'panels-top-left': '面板',
	'calendar-days': '日历',
	'folder-open': '文件夹',
	'house': '首页',
	'key-round': '钥匙',
	'tag': '标签',
	'contact': '联系人',
	'wrench': '工具',
	'wallet': '钱包',
	'message-square-text': '消息',
	'chart-no-axes-combined': '趋势',
	'settings': '设置',
	'menu': '菜单',
	'search': '搜索',
	'moon': '月亮',
	'maximize': '全屏',
	'bell': '通知',
	'palette': '主题',
	'house-plus': '添加房屋',
	'user-plus': '添加用户',
	'file-check': '文件确认',
	'banknote': '纸币',
	'calendar-check': '日程',
	'door-open': '房门',
	'users': '用户组',
	'hourglass': '沙漏',
	'store': '商铺',
	'badge-dollar-sign': '金额',
	'chevron-down': '向下',
	'arrow-right': '向右',
	'plus': '新增',
	'x': '关闭',
	'clock': '时间',
	'circle-check': '完成',
	'heart': '喜爱',
	'shopping-cart': '购物车',
	'star': '星标',
	'mail': '邮件',
	'phone': '电话',
	'map-pin': '定位',
	'globe': '网站',
	'camera': '相机',
	'image': '图片',
	'bookmark': '书签',
	'pencil': '编辑',
	'trash-2': '删除',
	'lock': '锁',
	'shield': '权限',
	'truck': '物流',
	'package': '商品',
};

export function iconName(value: string) {
	const key = value.trim();
	return Object.hasOwn(icons, key) ? key : Object.keys(icons).find(name => icons[name] === key);
}

export const workspaces = { matrix: '开关矩阵', conversation: '本地会话', records: '本地列表', cards: '本地卡片', calendar: '日历', pipeline: '分栏看板', preferences: '本地设置', entry: '本地录入' };
export const displays = { ...workspaces, area: '面积图', ring: '环形图', horizontal: '条形图', columns: '分组柱图', table: '搜索表格', feed: '分类动态' };
export type Display = keyof typeof displays;

/** Spreadsheet clipboard text uses tabs for cells and newlines for records. Keep trailing empty cells. */
export function pastedRows(text: string) {
	return text.split(/\r?\n/).filter(line => line.trim()).map(line => line.split('\t'));
}

/** Blank rows separate selectable datasets. The first header cell names each dataset. */
export function readDisplay(kind: Display, text: string) {
	const sheets = text.replace(/(?:\r?\n)+$/, '').split(/\r?\n[ \t]*\r?\n/);
	if (Object.hasOwn(workspaces, kind) || kind === 'feed' || kind === 'table') {
		if (sheets.length > 1) { throw new Error('表格和动态一次只接受一组数据，请去掉中间的空行'); }
	}
	return sheets.map((sheet, index) => {
		const [header, ...rows] = pastedRows(sheet);
		const where = '第 ' + (index + 1) + ' 组';
		if (!header || header.length < 2 || (!rows.length && !Object.hasOwn(workspaces, kind))) { throw new Error(where + ' 需要表头和至少一行两列数据'); }
		if (kind === 'matrix' && rows.some(row => row.slice(1).some(cell => !['0', '1'].includes(cell)))) {
			throw new Error('开关矩阵首列为项目名称，其余单元格用 1 表示开启、0 表示关闭');
		}
		if (kind === 'conversation' && header.length !== 3) { throw new Error('会话需要联系人、消息、回复三列'); }
		if (kind === 'feed' && header.length !== 4) { throw new Error('分类动态按分类、标题、内容、时间四列粘贴'); }
		if ((kind === 'ring' || kind === 'horizontal') && header.length !== 2) { throw new Error('请粘贴分类和数值两列'); }
		if (sheets.length > 1 && !header[0].trim()) { throw new Error(where + ' 请在左上角填写切换名称'); }
		if (kind === 'calendar' && rows.some(row => !/^\d{4}-\d{2}-\d{2}$/.test(row[0]) || !Number.isFinite(Date.parse(row[0])) || new Date(row[0]).toISOString().slice(0, 10) !== row[0])) {
			throw new Error('日历第一列需要 YYYY-MM-DD 日期');
		}
		let total = 0;
		rows.forEach((row, rowIndex) => {
			const line = where + '第 ' + (rowIndex + 2) + ' 行';
			if (row.length !== header.length) { throw new Error(line + ' 应有 ' + header.length + ' 列，实际 ' + row.length + ' 列'); }
			if (Object.hasOwn(workspaces, kind) || kind === 'feed' || kind === 'table') { return; }
			row.slice(1).forEach((value, column) => {
				if (!value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0) {
					throw new Error(line + '第 ' + (column + 2) + ' 列应为非负数字');
				}
				total += Number(value);
			});
		});
		if (kind === 'ring' && !total) { throw new Error(where + ' 环形图合计必须大于零'); }
		return { header, rows };
	});
}

/** Summary tiles are authored snapshots, separate from the editable rows in a preview session. */
export function readMetrics(text: string) {
	const tiles = pastedRows(text);
	tiles.forEach(([title, value, , extra], index) => {
		if (!title?.trim() || !value?.trim() || extra !== undefined) {
			throw new Error('指标第 ' + (index + 1) + ' 行需填写名称、数值和可选说明，用制表符分隔');
		}
	});
	return tiles;
}
