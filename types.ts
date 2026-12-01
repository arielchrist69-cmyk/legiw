export type Language = 'fr' | 'en';

export type PlanTier = 'starter' | 'pro' | 'enterprise';
export type CompanyRole = 'owner' | 'admin' | 'agent';
export type ChannelType = 'whatsapp' | 'email' | 'web' | 'phone';
export type PriorityLevel = 'low' | 'normal' | 'high' | 'urgent';
export type ConversationStatus = 'open' | 'pending' | 'resolved';
export type TicketStatus = 'new' | 'in_progress' | 'waiting_client' | 'resolved' | 'closed';
export type TicketCategory = 'support' | 'billing' | 'account' | 'sales';
export type ClientStatus = 'active' | 'vip' | 'inactive';
export type SasPayMethod = 'mtn_momo' | 'orange_money' | 'wave' | 'card';
export type SasPayCurrency = 'XOF' | 'XAF' | 'EUR';
export type CompanyCurrency = 'XOF' | 'XAF' | 'EUR' | 'USD';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roleTitle: string;
  isDemo: boolean;
}

export interface Company {
  id: string;
  owner_id: string;
  name: string;
  slug: string;
  sector: string;
  currency: string;
  support_email: string;
  support_phone: string;
  ticket_prefix: string;
  plan: PlanTier;
  plan_status: string;
  next_billing_at: string | null;
  created_at: string;
  role: CompanyRole;
}

export interface CompanyMember {
  id: string;
  user_id: string;
  role: CompanyRole;
  member_name: string;
  member_email: string;
  created_at: string;
}

export interface CompanyInvite {
  id: string;
  full_name: string;
  email: string;
  role: 'admin' | 'agent';
  status: string;
  created_at: string;
}

export interface DashboardMetrics {
  clientsCount: number;
  openConversations: number;
  pendingConversations: number;
  totalConversations: number;
  activeTickets: number;
  urgentTickets: number;
  resolvedTickets: number;
  resolutionRate: number;
  mobileMoneyTotal: number;
}

export interface DashboardResponse {
  metrics: DashboardMetrics;
  channelBreakdown: Array<{ channel: ChannelType; count: number }>;
  recentConversations: Array<{
    id: string;
    subject: string;
    channel: ChannelType;
    status: ConversationStatus;
    priority: PriorityLevel;
    unread_count: number;
    last_message_preview: string;
    last_message_at: string;
    client_name: string;
    client_org: string;
  }>;
  recentTickets: Array<{
    id: string;
    reference: string;
    title: string;
    category: TicketCategory;
    priority: PriorityLevel;
    status: TicketStatus;
    due_date: string | null;
    updated_at: string;
    client_name: string;
  }>;
  recentActivity: Array<{
    id: string;
    actor_name: string;
    action_type: string;
    summary: string;
    created_at: string;
  }>;
}

export interface ClientRecord {
  id: string;
  company_id: string;
  full_name: string;
  email: string;
  phone: string;
  organization: string;
  preferred_channel: ChannelType;
  status: ClientStatus;
  notes: string;
  conversations_count: number;
  tickets_count: number;
  created_at: string;
  updated_at: string;
}

export interface ConversationRecord {
  id: string;
  company_id: string;
  client_id: string;
  assigned_user_id: string | null;
  channel: ChannelType;
  subject: string;
  status: ConversationStatus;
  priority: PriorityLevel;
  unread_count: number;
  last_message_preview: string;
  last_message_at: string;
  created_at: string;
  client_name: string;
  client_email: string;
  client_phone: string;
  client_org: string;
}

export interface MessageRecord {
  id: string;
  company_id: string;
  conversation_id: string;
  sender_type: 'client' | 'agent' | 'system';
  sender_name: string;
  sender_user_id: string | null;
  message_type: 'reply' | 'internal_note';
  body: string;
  created_at: string;
}

export interface TicketRecord {
  id: string;
  company_id: string;
  reference: string;
  client_id: string;
  conversation_id: string | null;
  assigned_user_id: string | null;
  title: string;
  description: string;
  category: TicketCategory;
  priority: PriorityLevel;
  status: TicketStatus;
  resolution_note: string;
  due_date: string | null;
  created_at: string;
  updated_at: string;
  client_name: string;
  client_org: string;
  client_email: string;
}

export interface CannedResponseRecord {
  id: string;
  title: string;
  shortcut: string;
  body: string;
  created_at: string;
}

export interface SasPayPlanInfo {
  id: PlanTier;
  name: string;
  tagline: string;
  priceXaf: number;
  priceEur: number;
  limits: {
    agents: string;
    clients: string;
    channels: string;
    sla: string;
  };
}

export interface SasPayConfigStatus {
  configured: boolean;
  environment: 'sandbox' | 'production';
  mode: 'live' | 'sandbox';
  baseUrl: string;
  secretKeyConfigured: boolean;
  webhookConfigured: boolean;
  supportedMethods: SasPayMethod[];
}

export interface SasPayOperatorInfo {
  label: string;
  ussdCode: string;
  instructions: string;
}

export interface SasPayTransactionRecord {
  id: string;
  reference: string;
  provider_tx_id: string;
  checkout_session_id: string;
  saspay_tx_id: string;
  checkout_url: string;
  tx_type: 'subscription' | 'client_payment';
  client_id: string | null;
  conversation_id: string | null;
  client_name?: string | null;
  plan_id: string;
  description: string;
  amount: number;
  currency: string;
  country: string;
  payment_method: SasPayMethod;
  operator_label: string;
  ussd_code: string;
  customer_phone: string;
  customer_email: string;
  status: 'pending' | 'succeeded' | 'failed' | 'cancelled';
  mode: 'sandbox' | 'live';
  failure_reason: string;
  paid_at: string | null;
  subscription_start_at: string | null;
  subscription_end_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionRecord {
  id: string;
  plan_id: PlanTier;
  status: string;
  saspay_session_id: string;
  saspay_tx_id: string;
  reference: string;
  amount: number;
  currency: string;
  paid_at: string;
  starts_at: string;
  ends_at: string;
  created_at: string;
}
