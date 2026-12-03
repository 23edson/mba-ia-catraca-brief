export type UserRole = "participant" | "organizer";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  config: { notifyOn401?: boolean } = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: "same-origin",
  });

  const data = (await res.json().catch(() => null)) as {
    error?: string;
    message?: string;
  } | null;

  if (!res.ok) {
    if (res.status === 401 && config.notifyOn401 !== false) {
      unauthorizedHandler?.();
    }
    throw new ApiError(
      res.status,
      data?.error ?? "request_failed",
      data?.message ?? "Não foi possível concluir a requisição.",
    );
  }

  return data as T;
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  try {
    const res = await apiRequest<{ user: AuthUser }>(
      "/api/auth/me",
      { method: "GET" },
      { notifyOn401: false },
    );
    return res.user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return null;
    }
    throw err;
  }
}

export async function loginUser(
  email: string,
  password: string,
): Promise<AuthUser> {
  const res = await apiRequest<{ user: AuthUser }>(
    "/api/auth/login",
    {
      method: "POST",
      body: JSON.stringify({ email, password }),
    },
    { notifyOn401: false },
  );
  return res.user;
}

export async function registerParticipant(
  name: string,
  email: string,
  password: string,
): Promise<AuthUser> {
  const res = await apiRequest<{ user: AuthUser }>(
    "/api/auth/register",
    {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    },
    { notifyOn401: false },
  );
  return res.user;
}

export async function logoutUser(): Promise<void> {
  await apiRequest<{ ok: boolean }>(
    "/api/auth/logout",
    { method: "POST" },
    { notifyOn401: false },
  );
}

export type EventStatus = "draft" | "published" | "cancelled";

export interface OrganizerEvent {
  id: string;
  name: string;
  startsAt: string;
  location: string;
  capacity: number;
  priceCents: number;
  status: EventStatus;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CancelledOrganizerEvent = OrganizerEvent & {
  availableSeats: 0;
  refundedTickets: number;
  cancelledTickets: number;
};

export interface PublicEvent {
  id: string;
  name: string;
  startsAt: string;
  location: string;
  priceCents: number;
  availableSeats: number;
}

export type TicketStatus =
  | "pending"
  | "confirmed"
  | "declined"
  | "cancelled"
  | "refunded";

export interface PurchaseResponse {
  ticketId: string;
  code: string;
  eventId: string;
  priceCents: number;
  status: "pending";
  createdAt: string;
}

export interface ParticipantTicket {
  ticketId: string;
  code: string;
  eventId: string;
  eventName: string;
  eventStartsAt: string;
  eventLocation: string;
  priceCents: number;
  status: TicketStatus;
  createdAt: string;
}

export interface NewEventInput {
  name: string;
  startsAt: string;
  location: string;
  capacity: number;
  priceCents: number;
}

export interface OrganizerDashboard {
  eventId: string;
  eventStatus: EventStatus;
  confirmedCount: number;
  pendingCount: number;
  checkedInCount: number;
  availableSeats: number;
  revenueCents: number;
  refundedCount: number;
}

export interface CheckInResponse {
  admitted: boolean;
  code: string;
  message: string;
  usedAt: string;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export const listEvents = () =>
  apiRequest<{ events: PublicEvent[] }>("/api/events").then((r) => r.events);
export const purchaseTicket = (eventId: string, cardNumber: string) =>
  apiRequest<PurchaseResponse>(
    `/api/events/${encodeURIComponent(eventId)}/purchases`,
    json("POST", { cardNumber }),
  );
export const listMyTickets = () =>
  apiRequest<{ tickets: ParticipantTicket[] }>("/api/me/tickets").then(
    (r) => r.tickets,
  );
export const listOrganizerEvents = () =>
  apiRequest<{ events: OrganizerEvent[] }>("/api/organizer/events").then(
    (r) => r.events,
  );
export const createEvent = (input: NewEventInput) =>
  apiRequest<OrganizerEvent>("/api/organizer/events", json("POST", input));
export const getOrganizerEvent = (id: string) =>
  apiRequest<OrganizerEvent>(`/api/organizer/events/${encodeURIComponent(id)}`);
export const getOrganizerDashboard = (id: string) =>
  apiRequest<OrganizerDashboard>(
    `/api/organizer/events/${encodeURIComponent(id)}/dashboard`,
  );
export const checkInEventTicket = (id: string, code: string) =>
  apiRequest<CheckInResponse>(
    `/api/organizer/events/${encodeURIComponent(id)}/check-in`,
    json("POST", { code }),
  );
export const patchEvent = (id: string, input: Partial<NewEventInput>) =>
  apiRequest<OrganizerEvent>(
    `/api/organizer/events/${encodeURIComponent(id)}`,
    json("PATCH", input),
  );
export const publishEvent = (id: string) =>
  apiRequest<OrganizerEvent>(
    `/api/organizer/events/${encodeURIComponent(id)}/publish`,
    json("POST"),
  );
export const cancelEvent = (id: string) =>
  apiRequest<CancelledOrganizerEvent>(
    `/api/organizer/events/${encodeURIComponent(id)}/cancel`,
    json("POST"),
  );
