import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// All money columns are integer rupiah. Never use floats for money.

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const userRole = pgEnum("user_role", ["owner", "admin", "cashier", "kitchen"]);
export const orderSource = pgEnum("order_source", ["pos", "table_qr"]);
export const orderStatus = pgEnum("order_status", [
  "pending_payment",
  "paid",
  "preparing",
  "ready",
  "served",
  "cancelled",
  "expired",
]);
export const orderPaymentStatus = pgEnum("order_payment_status", [
  "unpaid",
  "partial",
  "paid",
  "refunded",
]);
// bank_transfer = virtual account via the gateway (auto-confirmed);
// manual_transfer = transfer to the outlet's own account, confirmed by a cashier from the uploaded proof.
export const paymentMethod = pgEnum("payment_method", [
  "cash",
  "qris",
  "card_manual",
  "bank_transfer",
  "manual_transfer",
  // Xendit hosted checkout (invoice): the customer picks e-wallet, card, etc. on Xendit's page
  "xendit_checkout",
]);
export const paymentStatus = pgEnum("payment_status", [
  "pending",
  "settled",
  "failed",
  "expired",
  "refunded",
]);
export const shiftStatus = pgEnum("shift_status", ["open", "closed"]);

export const outlets = pgTable("outlets", {
  id: id(),
  name: text("name").notNull(),
  address: text("address"),
  invoicePrefix: text("invoice_prefix").notNull(),
  // basis points: 1100 = 11%
  taxRateBps: integer("tax_rate_bps").notNull().default(0),
  serviceChargeBps: integer("service_charge_bps").notNull().default(0),
  // table orders: true = pay before kitchen, false = pay after eating
  payFirst: boolean("pay_first").notNull().default(true),
  // destination for manual transfers; the option is hidden from customers until all three are set
  bankName: text("bank_name"),
  bankAccountNumber: text("bank_account_number"),
  bankAccountHolder: text("bank_account_holder"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    role: userRole("role").notNull().default("cashier"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("users_outlet_idx").on(t.outletId)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("accounts_user_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: id(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

export const diningTables = pgTable(
  "dining_tables",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    name: text("name").notNull(),
    // random, unguessable token embedded in the table QR code; regenerate if leaked
    qrToken: text("qr_token").notNull().unique(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("dining_tables_outlet_name_idx").on(t.outletId, t.name)],
);

export const categories = pgTable(
  "categories",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    needsKitchen: boolean("needs_kitchen").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("categories_outlet_idx").on(t.outletId)],
);

export const products = pgTable(
  "products",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    categoryId: uuid("category_id").references(() => categories.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    sku: text("sku"),
    barcode: text("barcode"),
    price: integer("price").notNull(),
    trackStock: boolean("track_stock").notNull().default(true),
    stock: integer("stock").notNull().default(0),
    // object key in the Neon "uploads" bucket; the API returns a presigned URL, never the key's bytes
    imageKey: text("image_key"),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("products_outlet_idx").on(t.outletId),
    uniqueIndex("products_outlet_sku_idx").on(t.outletId, t.sku),
    uniqueIndex("products_outlet_barcode_idx").on(t.outletId, t.barcode),
    check("products_price_check", sql`${t.price} >= 0`),
    // DB-level guard against overselling under concurrent checkouts
    check("products_stock_check", sql`${t.stock} >= 0`),
  ],
);

export const modifierGroups = pgTable(
  "modifier_groups",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    name: text("name").notNull(),
    minSelect: integer("min_select").notNull().default(0),
    maxSelect: integer("max_select").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [index("modifier_groups_outlet_idx").on(t.outletId)],
);

export const modifiers = pgTable(
  "modifiers",
  {
    id: id(),
    groupId: uuid("group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceDelta: integer("price_delta").notNull().default(0),
    sortOrder: integer("sort_order").notNull().default(0),
    active: boolean("active").notNull().default(true),
  },
  (t) => [index("modifiers_group_idx").on(t.groupId)],
);

export const productModifierGroups = pgTable(
  "product_modifier_groups",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    groupId: uuid("group_id")
      .notNull()
      .references(() => modifierGroups.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.productId, t.groupId] })],
);

export const shifts = pgTable(
  "shifts",
  {
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    cashierId: uuid("cashier_id")
      .notNull()
      .references(() => users.id),
    status: shiftStatus("status").notNull().default("open"),
    openingCash: integer("opening_cash").notNull(),
    expectedCash: integer("expected_cash"),
    closingCash: integer("closing_cash"),
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
  },
  (t) => [index("shifts_outlet_status_idx").on(t.outletId, t.status)],
);

export const orders = pgTable(
  "orders",
  {
    // random uuid doubles as the unguessable id for the customer order-status page
    id: id(),
    outletId: uuid("outlet_id")
      .notNull()
      .references(() => outlets.id),
    invoiceNo: text("invoice_no").notNull(),
    source: orderSource("source").notNull().default("pos"),
    tableId: uuid("table_id").references(() => diningTables.id, { onDelete: "set null" }),
    shiftId: uuid("shift_id").references(() => shifts.id),
    cashierId: uuid("cashier_id").references(() => users.id),
    customerName: text("customer_name"),
    status: orderStatus("status").notNull().default("pending_payment"),
    paymentStatus: orderPaymentStatus("payment_status").notNull().default("unpaid"),
    subtotal: integer("subtotal").notNull(),
    discount: integer("discount").notNull().default(0),
    serviceCharge: integer("service_charge").notNull().default(0),
    tax: integer("tax").notNull().default(0),
    total: integer("total").notNull(),
    note: text("note"),
    cancelReason: text("cancel_reason"),
    // unpaid table orders auto-expire after this time
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("orders_outlet_invoice_idx").on(t.outletId, t.invoiceNo),
    index("orders_outlet_status_idx").on(t.outletId, t.status),
    index("orders_outlet_created_idx").on(t.outletId, t.createdAt),
    check("orders_total_check", sql`${t.total} >= 0`),
  ],
);

// Snapshot name and price at order time so old receipts and reports never change.
export const orderItems = pgTable(
  "order_items",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    productName: text("product_name").notNull(),
    unitPrice: integer("unit_price").notNull(),
    qty: integer("qty").notNull(),
    modifiersTotal: integer("modifiers_total").notNull().default(0),
    discount: integer("discount").notNull().default(0),
    lineTotal: integer("line_total").notNull(),
    note: text("note"),
  },
  (t) => [
    index("order_items_order_idx").on(t.orderId),
    check("order_items_qty_check", sql`${t.qty} > 0`),
  ],
);

export const orderItemModifiers = pgTable(
  "order_item_modifiers",
  {
    id: id(),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    modifierId: uuid("modifier_id").references(() => modifiers.id, { onDelete: "set null" }),
    groupName: text("group_name").notNull(),
    name: text("name").notNull(),
    priceDelta: integer("price_delta").notNull().default(0),
  },
  (t) => [index("order_item_modifiers_item_idx").on(t.orderItemId)],
);

// One order can have many payments (split payment, retried QRIS).
export const payments = pgTable(
  "payments",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id),
    method: paymentMethod("method").notNull(),
    status: paymentStatus("status").notNull().default("pending"),
    amount: integer("amount").notNull(),
    cashReceived: integer("cash_received"),
    changeAmount: integer("change_amount"),
    provider: text("provider"),
    // gateway transaction id; unique so duplicate webhooks are idempotent
    providerRef: text("provider_ref").unique(),
    providerPayload: jsonb("provider_payload"),
    // object key of the manual-transfer proof image in the "uploads" bucket
    proofKey: text("proof_key"),
    // gateway payments (QR code, virtual account) stop accepting money after this
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    receivedBy: uuid("received_by").references(() => users.id),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("payments_order_idx").on(t.orderId),
    check("payments_amount_check", sql`${t.amount} > 0`),
  ],
);

// An outlet that sends its daily sales to the ERP. Days are WIB calendar days.
export const erpLinks = pgTable("erp_links", {
  outletId: uuid("outlet_id")
    .primaryKey()
    .references(() => outlets.id, { onDelete: "cascade" }),
  // Only good for sending sales. Never returned by the API.
  key: text("key").notNull(),
  // the last day the ERP has; the next one to send is the day after
  sentThrough: date("sent_through").notNull(),
  // the ERP keeps a day it cannot record yet, for example because an item matches no product
  waiting: boolean("waiting").notNull().default(false),
  lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
