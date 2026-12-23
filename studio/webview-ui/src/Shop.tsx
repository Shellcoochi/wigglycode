/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useState, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react';
import type { Table } from '../../src/application';
import { priceCents, useQuery, type Order, type OrderItem, type Records } from './applicationRecords';
import { Button } from './components/ui/button';
import { ActionButton } from './studio/controls';
import { dateFormat, type Row } from './studio/RecordFields';
import './shop.css';

interface Cart {
	items: OrderItem[];
	requestId?: string;
	phase?: 'review' | 'sending' | 'failed';
	error?: string;
	receipt?: Order;
}

interface ShopSession {
	allowed: (table: Table, action: 'order' | 'manageOrders') => boolean;
	designing: boolean;
	login?: () => void;
	records: Records;
}

interface CartStore extends ShopSession {
	carts: Map<string, Cart>;
	save: (table: Table, cart: Cart) => void;
	favorites: Map<string, FavoriteUpdate>;
	setFavorite: (table: Table, productId: number, favorite: boolean, before: number[]) => void;
}

interface FavoriteUpdate {
	ids?: number[];
	pending?: number;
	error?: string;
}

const CartContext = createContext<CartStore | undefined>(undefined);
const FavoritesContext = createContext<number[] | undefined>(undefined);

/** Keep independent carts across site navigation and stock refreshes, scoped to this account. */
export function ShoppingSession({ children, ...session }: PropsWithChildren<ShopSession>) {
	const [carts, setCarts] = useState(() => new Map<string, Cart>());
	const [favorites, update] = useState(() => new Map<string, FavoriteUpdate>());
	function save(table: Table, cart: Cart) {
		setCarts(previous => new Map(previous).set(table.id, cart));
	}
	/** Publish the confirmed set to every instance. Only one write per catalog can be in flight. */
	async function setFavorite(table: Table, productId: number, favorite: boolean, before: number[]) {
		const publish = (next: FavoriteUpdate) => update(previous => new Map(previous).set(table.id, next));
		publish({ ids: before, pending: productId });
		try {
			publish({ ids: await session.records.setFavorite(table, productId, favorite) });
		} catch (error) {
			// The server may have committed before the response was lost. Re-read instead of rolling back.
			publish({ error: error.message });
		}
	}
	return <CartContext.Provider value={{ ...session, carts, save, favorites, setFavorite }}>{children}</CartContext.Provider>;
}

const yuan = new Intl.NumberFormat('zh-CN');
export function money(cents: number) {
	return '¥' + yuan.format(Math.floor(cents / 100)) + '.' + String(cents % 100).padStart(2, '0');
}

/** A changed line starts a new order. Retrying an unchanged checkout keeps its request ID. */
export function changeQuantity(cart: Cart, productId: number, quantity: number): Cart {
	const items = cart.items.filter(item => item.productId !== productId);
	if (quantity > 0) { items.push({ productId, quantity }); }
	return { items };
}

export function reviewOrder(cart: Cart): Cart {
	return { ...cart, requestId: cart.requestId ?? crypto.randomUUID(), phase: 'review' };
}

/** Receipts contain the product names and prices at checkout, independent of later edits. */
function Orders({ records, table, manager, latest }: { records: Records; table: Table; manager: boolean; latest?: number }) {
	const [revision, setRevision] = useState(0);
	const { data, error } = useQuery(useCallback(signal => records.orders(table, signal), [records, table, latest, revision]));
	return <section className="shop-orders">
		<header><h3>{manager ? '全部订单' : '我的订单'}</h3>
			<ActionButton title="刷新订单" icon="refresh" variant="ghost" onClick={() => setRevision(value => value + 1)} />
		</header>
		{error && <p role="alert" className="issue">{error}</p>}
		{!data && !error && <p className="muted">正在加载订单…</p>}
		{data?.length === 0 && <p className="muted">暂无订单</p>}
		{data?.map(order => <details key={order.id}>
			<summary>订单 #{order.id}
				{manager && <span>{order.member}</span>}
				<small>{dateFormat.format(new Date(order.createdAt))}</small>
				<strong>{money(order.totalCents)}</strong>
			</summary>
			{order.items.map(line => <div key={line.productId}>
				<span>{line.name}</span><small>{money(line.priceCents)} × {line.quantity}</small>
				<span>{money(line.priceCents * line.quantity)}</span>
			</div>)}
		</details>)}
	</section>;
}

type ProductActionProps = ComponentProps<typeof Button> & {
	table: Table;
	row: Row;
	action: 'cart' | 'favorite';
};

/** Read the row at click time. The detail dialog and the repeated card share one authorized cart. */
export function ProductAction({ table, row, action, children, ...props }: ProductActionProps) {
	const { allowed, carts, save, favorites, setFavorite, designing } = useContext(CartContext)!;
	const ids = useContext(FavoritesContext);
	if (!allowed(table, 'order')) { return null; }
	if (action === 'favorite') {
		const pending = favorites.get(table.id)?.pending;
		const saved = ids?.includes(row.id);
		return <Button {...props} type="button" aria-pressed={saved} aria-busy={pending === row.id}
			disabled={!ids || pending !== undefined} onClick={() => setFavorite(table, row.id, !saved, ids!)}>
			{pending === row.id ? '保存中…' : saved ? '取消收藏' : children}
		</Button>;
	}
	const cart = carts.get(table.id) ?? { items: [] };
	const quantity = cart.items.find(item => item.productId === row.id)?.quantity ?? 0;
	const available = Number(row[table.catalog!.stockField]);
	const disabled = !!table.activeFieldId && !row[table.activeFieldId];
	return <Button {...props} type="button" disabled={!designing && (!!cart.phase || disabled || quantity >= available)}
		aria-live="polite" onClick={() => save(table, changeQuantity(cart, row.id, quantity + 1))}>
		{disabled ? '商品已下架' : !available ? '已售罄' : quantity >= available ? '已达库存上限'
			: quantity ? '再加一件（已选 ' + quantity + '）' : children}
	</Button>;
}

interface ShopProps {
	table: Table;
	rows: Row[];
	columns?: number;
	favoritesOnly?: boolean;
	children: (products: Row[]) => ReactNode;
	refresh: () => void;
}

/** Keep product display fields and customer permissions separate from table management. */
export function Shop({ table, rows, columns, favoritesOnly, children, refresh }: ShopProps) {
	const { carts, save, records, allowed, login, favorites, designing } = useContext(CartContext)!;
	const buyer = allowed(table, 'order');
	const manager = allowed(table, 'manageOrders');
	const { nameField, priceField, stockField } = table.catalog!;
	const products = rows.filter(row => !table.activeFieldId || row[table.activeFieldId]);
	const [revision, retry] = useState(0);
	// A write updates all mounted storefronts. Reopening a page or refreshing stock mounts
	// a new storefront, which needs fresh member data unless a write is still pending.
	const latest = favorites.get(table.id);
	const [onEntry] = useState(latest);
	const updated = latest !== onEntry || latest?.pending !== undefined ? latest : undefined;
	// Sample products stay editable on a favorites-only canvas. Preview uses its own member data.
	const snapshot = designing && favoritesOnly ? products.map(row => row.id) : !buyer || designing ? [] : updated?.ids;
	const { data: saved, error } = useQuery(useCallback(signal => records.favorites(table, signal), [records, table, revision, updated]), snapshot);
	const visible = favoritesOnly ? products.filter(row => saved?.includes(row.id)) : products;
	const stock = new Map(products.map(row => [row.id, Number(row[stockField])]));
	const cart: Cart = carts.get(table.id) ?? { items: [] };
	const quantities = new Map(cart.items.map(item => [item.productId, item.quantity]));
	const lines = rows.filter(row => quantities.has(row.id)).map(row => ({
		id: row.id, name: String(row[nameField]), price: priceCents(row[priceField]),
		quantity: quantities.get(row.id)!, available: stock.get(row.id) ?? 0
	}));
	const total = lines.reduce((sum, item) => sum + item.price * item.quantity, 0);
	const tooLarge = !Number.isSafeInteger(total);
	const shortage = lines.some(item => item.quantity > item.available);
	const sending = cart.phase === 'sending';

	async function submit() {
		save(table, { ...cart, phase: 'sending', error: undefined });
		try {
			const receipt = await records.placeOrder(table, { requestId: cart.requestId!, items: cart.items });
			save(table, { items: [], receipt });
			refresh();
		} catch (error) {
			save(table, { ...cart, phase: 'failed', error: error.message });
		}
	}

	if (favoritesOnly && !buyer) {
		return login ? <Button onClick={login}>登录后查看收藏</Button> : <p className="muted">仅会员可查看个人收藏</p>;
	}
	return <section className="shop" aria-label={table.name}>
		<div className="shop-main" data-cart={buyer}>
			<div className="shop-catalog" data-columns={columns}>
				{error && <p role="alert" className="issue">{error}
					<ActionButton icon="refresh" onClick={() => retry(value => value + 1)}>重新加载收藏</ActionButton>
				</p>}
				{updated?.error && <p role="alert" className="issue">未能确认收藏操作 · {updated.error}</p>}
				{favoritesOnly && !saved && !error && <p className="muted">正在加载收藏…</p>}
				{!visible.length && (!favoritesOnly || saved) && <p className="muted">{favoritesOnly ? '还没有收藏的在售商品' : '暂无在售商品'}</p>}
				<FavoritesContext.Provider value={saved}>{children(visible)}</FavoritesContext.Provider>
			</div>
			{buyer && <section className="shop-cart" aria-label="购物车">
				<header><h3>{cart.phase ? '确认订单' : '购物车'}</h3>
					<ActionButton icon="refresh" title="刷新库存" variant="ghost" onClick={refresh} disabled={sending} />
				</header>
				{cart.receipt ? <p role="status">订单 #{cart.receipt.id} 已提交，合计 {money(cart.receipt.totalCents)}</p>
					: !lines.length && <p className="muted">购物车还是空的</p>}
				{lines.map(line => <div className="shop-line" key={line.id}>
					<strong>{line.name}</strong>
					<span>{money(line.price)} × {line.quantity}</span>
					{!cart.phase && <div className="shop-stepper">
						<button aria-label={'减少' + line.name} onClick={() => save(table, changeQuantity(cart, line.id, line.quantity - 1))}>−</button>
						<span>{line.quantity}</span>
						<button aria-label={'增加' + line.name} disabled={line.quantity >= line.available}
							onClick={() => save(table, changeQuantity(cart, line.id, line.quantity + 1))}>+</button>
					</div>}
					{line.quantity > line.available && <small>{line.available ? '仅剩 ' + line.available + ' 件' : '已无库存'}</small>}
				</div>)}
				{lines.length > 0 && <>
					<div className="shop-total"><span>合计</span><strong>{tooLarge ? '金额超出范围' : money(total)}</strong></div>
					{cart.error && <p className="issue" role="alert">{cart.error}</p>}
					{cart.phase ? <div className="shop-confirm">
						<Button variant="outline" disabled={sending} onClick={() => save(table, { ...cart, phase: undefined, error: undefined })}>返回修改</Button>
						<Button disabled={sending || (cart.phase !== 'failed' && (shortage || tooLarge))} onClick={submit}>
							{sending ? '提交中…' : cart.phase === 'failed' ? '重试下单' : '确认下单'}
						</Button>
					</div> : <Button disabled={shortage || tooLarge} onClick={() => save(table, reviewOrder(cart))}>去结算</Button>}
				</>}
			</section>}
		</div>
		{login && <Button onClick={login}>登录后下单</Button>}
		{!favoritesOnly && (buyer || manager) && <Orders records={records} table={table} manager={manager} latest={cart.receipt?.id} />}
	</section>;
}
