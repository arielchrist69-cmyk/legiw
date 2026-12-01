import type {
  AuthUser,
  CannedResponseRecord,
  ChannelType,
  ClientRecord,
  ClientStatus,
  Company,
  CompanyCurrency,
  CompanyInvite,
  CompanyMember,
  ConversationRecord,
  ConversationStatus,
  DashboardResponse,
  MessageRecord,
  PriorityLevel,
  SasPayConfigStatus,
  SasPayCurrency,
  SasPayMethod,
  SasPayOperatorInfo,
  SasPayPlanInfo,
  SasPayTransactionRecord,
  SubscriptionRecord,
  TicketCategory,
  TicketRecord,
  TicketStatus,
} from '../types.ts';

// Keep auth token strictly in memory; rely on HttpOnly cookie across page reloads
let inMemoryToken: string | null = null;

export function setInMemoryAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'include',
  });

  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = {};
  }

  if (!response.ok) {
    const msg =
      (typeof parsed.error === 'string' && parsed.error) ||
      `Erreur serveur (${response.status})`;
    const code = typeof parsed.code === 'string' ? parsed.code : undefined;
    throw new ApiError(msg, response.status, code);
  }

  return parsed as unknown as T;
}

export function isSafeHttpsCheckoutUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export interface DemoAccountPublic {
  key: string;
  email: string;
  fullName: string;
  role: 'owner' | 'agent';
  companyName: string;
  companyId: string;
  currency: 'XAF' | 'XOF';
  sector: string;
  badge: string;
}

export const authApi = {
  async me(): Promise<{ user: AuthUser; companies: Company[] }> {
    return request('/api/auth/me');
  },
  async login(payload: { email: string; password: string }): Promise<{
    token: string;
    user: AuthUser;
    companies: Company[];
  }> {
    const res = await request<{ token: string; user: AuthUser; companies: Company[] }>(
      '/api/auth/login',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    setInMemoryAuthToken(res.token);
    return res;
  },
  async register(payload: {
    email: string;
    password: string;
    fullName: string;
    companyName?: string;
    roleTitle?: string;
  }): Promise<{
    token: string;
    user: AuthUser;
    companies: Company[];
  }> {
    const res = await request<{ token: string; user: AuthUser; companies: Company[] }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
    setInMemoryAuthToken(res.token);
    return res;
  },
  async demo(): Promise<{ token: string; user: AuthUser; companies: Company[] }> {
    const res = await request<{ token: string; user: AuthUser; companies: Company[] }>(
      '/api/auth/demo',
      { method: 'POST' }
    );
    setInMemoryAuthToken(res.token);
    return res;
  },
  async getDemoAccounts(): Promise<{ accounts: DemoAccountPublic[] }> {
    return request('/api/auth/demo-accounts');
  },
  async demoLogin(key: string): Promise<{ token: string; user: AuthUser; companies: Company[] }> {
    const res = await request<{ token: string; user: AuthUser; companies: Company[] }>(
      '/api/auth/demo-login',
      {
        method: 'POST',
        body: JSON.stringify({ key }),
      }
    );
    setInMemoryAuthToken(res.token);
    return res;
  },
  async logout(): Promise<void> {
    try {
      await request('/api/auth/logout', { method: 'POST' });
    } finally {
      setInMemoryAuthToken(null);
    }
  },
  async updateProfile(payload: {
    fullName?: string;
    roleTitle?: string;
    currentPassword?: string;
    newPassword?: string;
  }): Promise<{ user: AuthUser }> {
    return request('/api/auth/me', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
};

export const companiesApi = {
  async list(): Promise<{ companies: Company[] }> {
    return request('/api/companies');
  },
  async create(payload: {
    name: string;
    sector: string;
    currency: CompanyCurrency;
    supportEmail: string;
    supportPhone: string;
    ticketPrefix: string;
  }): Promise<{ company: Company }> {
    return request('/api/companies', {
      method: 'POST',
      body: JSON.stringify({ ...payload, populateSample: false }),
    });
  },
  async update(
    companyId: string,
    payload: {
      name: string;
      sector: string;
      currency: CompanyCurrency;
      supportEmail: string;
      supportPhone: string;
      ticketPrefix: string;
    }
  ): Promise<{ company: Company }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async dashboard(companyId: string): Promise<DashboardResponse> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/dashboard`);
  },
  async members(companyId: string): Promise<{
    members: CompanyMember[];
    invites: CompanyInvite[];
  }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/members`);
  },
  async inviteMember(
    companyId: string,
    payload: { fullName: string; email: string; role: 'admin' | 'agent' }
  ): Promise<
    | { type: 'member'; id: string }
    | { type: 'invite'; invite: CompanyInvite }
  > {
    return request(`/api/companies/${encodeURIComponent(companyId)}/members`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async removeMember(companyId: string, memberId: string): Promise<{ ok: boolean }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/members/${encodeURIComponent(memberId)}`,
      { method: 'DELETE' }
    );
  },
  async revokeInvite(companyId: string, inviteId: string): Promise<{ ok: boolean }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: 'DELETE' }
    );
  },
};

export const clientsApi = {
  async list(companyId: string): Promise<{ clients: ClientRecord[] }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/clients`);
  },
  async create(
    companyId: string,
    payload: {
      fullName: string;
      email: string;
      phone: string;
      organization: string;
      preferredChannel: ChannelType;
      status: ClientStatus;
      notes: string;
    }
  ): Promise<{ client: ClientRecord }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/clients`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async update(
    companyId: string,
    clientId: string,
    payload: Partial<{
      fullName: string;
      email: string;
      phone: string;
      organization: string;
      preferredChannel: ChannelType;
      status: ClientStatus;
      notes: string;
    }>
  ): Promise<{ client: ClientRecord }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/clients/${encodeURIComponent(clientId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },
  async remove(companyId: string, clientId: string): Promise<{ ok: boolean }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/clients/${encodeURIComponent(clientId)}`,
      { method: 'DELETE' }
    );
  },
};

export const inboxApi = {
  async listConversations(companyId: string): Promise<{ conversations: ConversationRecord[] }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/conversations`);
  },
  async createConversation(
    companyId: string,
    payload: {
      clientId: string;
      subject: string;
      channel: ChannelType;
      priority: PriorityLevel;
      initialMessage: string;
      senderRole: 'agent' | 'client';
    }
  ): Promise<{ conversation: ConversationRecord }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/conversations`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateConversation(
    companyId: string,
    convId: string,
    payload: {
      status?: ConversationStatus;
      priority?: PriorityLevel;
      markRead?: boolean;
      assignedUserId?: string | null;
    }
  ): Promise<{ conversation: ConversationRecord }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/conversations/${encodeURIComponent(convId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },
  async listMessages(
    companyId: string,
    convId: string
  ): Promise<{ messages: MessageRecord[] }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/conversations/${encodeURIComponent(convId)}/messages`
    );
  },
  async sendMessage(
    companyId: string,
    convId: string,
    payload: { body: string; mode: 'reply' | 'internal_note' }
  ): Promise<{ message: MessageRecord }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/conversations/${encodeURIComponent(convId)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  },
  async listCanned(companyId: string): Promise<{ templates: CannedResponseRecord[] }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/canned-responses`);
  },
  async createCanned(
    companyId: string,
    payload: { title: string; shortcut: string; body: string }
  ): Promise<{ template: CannedResponseRecord }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/canned-responses`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async deleteCanned(companyId: string, templateId: string): Promise<{ ok: boolean }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/canned-responses/${encodeURIComponent(templateId)}`,
      { method: 'DELETE' }
    );
  },
};

export const ticketsApi = {
  async list(companyId: string): Promise<{ tickets: TicketRecord[] }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/tickets`);
  },
  async create(
    companyId: string,
    payload: {
      clientId: string;
      conversationId?: string | null;
      title: string;
      description: string;
      category: TicketCategory;
      priority: PriorityLevel;
      dueDate?: string;
    }
  ): Promise<{ ticket: TicketRecord }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/tickets`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async update(
    companyId: string,
    ticketId: string,
    payload: {
      title?: string;
      description?: string;
      category?: TicketCategory;
      priority?: PriorityLevel;
      status?: TicketStatus;
      resolutionNote?: string;
      dueDate?: string;
      assignedUserId?: string | null;
    }
  ): Promise<{ ticket: TicketRecord }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/tickets/${encodeURIComponent(ticketId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  },
  async remove(companyId: string, ticketId: string): Promise<{ ok: boolean }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/tickets/${encodeURIComponent(ticketId)}`,
      { method: 'DELETE' }
    );
  },
};

export const billingApi = {
  async saspayStatus(companyId: string): Promise<{
    config: SasPayConfigStatus;
    plans: SasPayPlanInfo[];
    operators: Record<SasPayMethod, SasPayOperatorInfo>;
    transactions: SasPayTransactionRecord[];
    subscriptions: SubscriptionRecord[];
    webhookPath: string;
  }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/payments/saspay/status`);
  },
  async subscriptions(companyId: string): Promise<{
    company: {
      id: string;
      plan: 'starter' | 'pro' | 'enterprise';
      plan_status: string;
      next_billing_at: string | null;
    };
    subscriptions: SubscriptionRecord[];
  }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/subscriptions`);
  },
  async createCheckout(
    companyId: string,
    payload: {
      txType: 'subscription' | 'client_payment';
      planId?: 'pro' | 'enterprise';
      currency: SasPayCurrency;
      country: string;
      paymentMethod: SasPayMethod;
      customerPhone?: string;
      customerEmail: string;
      description?: string;
      amount?: number;
      clientId?: string | null;
      conversationId?: string | null;
    }
  ): Promise<{
    transaction: SasPayTransactionRecord;
    sessionId: string;
    checkoutUrl: string;
    mode: 'sandbox' | 'live';
    deduplicated: boolean;
  }> {
    return request(`/api/companies/${encodeURIComponent(companyId)}/payments/saspay/checkout`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async verifySessionStatus(
    companyId: string,
    sessionId: string
  ): Promise<{
    cached: boolean;
    throttled?: boolean;
    remoteStatus?: string;
    duplicate?: boolean;
    activated: boolean;
    transaction: SasPayTransactionRecord;
    company?: Company;
  }> {
    return request(
      `/api/companies/${encodeURIComponent(companyId)}/payments/saspay/sessions/${encodeURIComponent(sessionId)}/status`
    );
  },
};
