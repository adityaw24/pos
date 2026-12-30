import type { Role } from "./auth";

export type StaffSocket = { userId: string; outletId: string; role: Role };

const TTL_MS = 30_000;
const tickets = new Map<string, StaffSocket & { expiresAt: number }>();

/**
 * The session cookie belongs to the web app's domain, so a socket to another domain does not carry it.
 * The page asks for a ticket with its cookie and opens the socket with that. Kept in memory: one API instance.
 */
export function issueTicket(staff: StaffSocket): string {
  const now = Date.now();
  for (const [ticket, entry] of tickets) {
    if (entry.expiresAt > now) break; // oldest first
    tickets.delete(ticket);
  }
  const ticket = crypto.randomUUID();
  tickets.set(ticket, { ...staff, expiresAt: now + TTL_MS });
  return ticket;
}

/** Each ticket works once, so one that ends up in a log is useless. */
export function redeemTicket(ticket: string): StaffSocket | null {
  const entry = tickets.get(ticket);
  tickets.delete(ticket);
  if (!entry || entry.expiresAt <= Date.now()) return null;
  return { userId: entry.userId, outletId: entry.outletId, role: entry.role };
}
