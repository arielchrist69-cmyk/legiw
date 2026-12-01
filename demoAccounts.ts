import crypto from 'node:crypto';
import { db, generateId, logActivity, nowIso } from './db.ts';
import type { DbClient } from './db.ts';
import { hashPassword } from './security.ts';
import { seedDefaultCannedResponses } from './seed.ts';

function minutesAgo(mins: number): string {
  return new Date(Date.now() - mins * 60_000).toISOString();
}

export interface DemoAccountDescriptor {
  key: string;
  email: string;
  password: string;
  fullName: string;
  role: 'owner' | 'agent';
  companyName: string;
  companyId: string;
  currency: 'XAF' | 'XOF';
  sector: string;
  badge: string;
}

export const DEMO_PASSWORD_DEFAULT = 'ReplyDesk2026!';

export const DEMO_ACCOUNTS: readonly DemoAccountDescriptor[] = [
  {
    key: 'atelier_owner',
    email: 'demo.admin@replydesk.app',
    password: DEMO_PASSWORD_DEFAULT,
    fullName: 'Ariel Christ',
    role: 'owner',
    companyName: 'Atelier Digital Express',
    companyId: 'cmp_demo_atelier',
    currency: 'XAF',
    sector: 'E-commerce & Logistique Omnicanale',
    badge: 'Atelier Digital · Owner (XAF)',
  },
  {
    key: 'atelier_agent',
    email: 'demo.agent@replydesk.app',
    password: DEMO_PASSWORD_DEFAULT,
    fullName: 'Sarah Kamga',
    role: 'agent',
    companyName: 'Atelier Digital Express',
    companyId: 'cmp_demo_atelier',
    currency: 'XAF',
    sector: 'E-commerce & Logistique Omnicanale',
    badge: 'Atelier Digital · Agent support',
  },
  {
    key: 'sahel_owner',
    email: 'demo.sahel@replydesk.app',
    password: DEMO_PASSWORD_DEFAULT,
    fullName: 'Ibrahim Traoré',
    role: 'owner',
    companyName: 'Sahel Logistics & Tech',
    companyId: 'cmp_demo_sahel',
    currency: 'XOF',
    sector: 'Fintech & Services Cloud',
    badge: 'Sahel Tech · Owner (XOF)',
  },
  {
    key: 'sahel_agent',
    email: 'demo.sahel.agent@replydesk.app',
    password: DEMO_PASSWORD_DEFAULT,
    fullName: 'Fatou Diallo',
    role: 'agent',
    companyName: 'Sahel Logistics & Tech',
    companyId: 'cmp_demo_sahel',
    currency: 'XOF',
    sector: 'Fintech & Services Cloud',
    badge: 'Sahel Tech · Agent support',
  },
];

export async function seedTwoDemoWorkspaces(
  client?: DbClient
): Promise<{ atelierId: string; sahelId: string }> {
  const runner = async (tx: DbClient) => {
    // Shared advisory lock to avoid race conditions if multiple workers run migrations / seeds
    await tx.execute("SELECT pg_advisory_xact_lock(hashtextextended('seed_two_demo_workspaces', 0))");

    const passwordHash = hashPassword(DEMO_PASSWORD_DEFAULT);
    const now = nowIso();

    // 1. Ensure users exist
    const users = [
      {
        id: 'usr_demo_atelier_admin',
        email: 'demo.admin@replydesk.app',
        fullName: 'Ariel Christ',
        roleTitle: 'Fondateur & Dirigeant',
      },
      {
        id: 'usr_demo_atelier_agent',
        email: 'demo.agent@replydesk.app',
        fullName: 'Sarah Kamga',
        roleTitle: 'Conseillère Support Client',
      },
      {
        id: 'usr_demo_sahel_admin',
        email: 'demo.sahel@replydesk.app',
        fullName: 'Ibrahim Traoré',
        roleTitle: 'Directeur des Opérations',
      },
      {
        id: 'usr_demo_sahel_agent',
        email: 'demo.sahel.agent@replydesk.app',
        fullName: 'Fatou Diallo',
        roleTitle: 'Responsable Support Sahel',
      },
    ];

    for (const u of users) {
      await tx.execute(
        `INSERT INTO users (id, email, full_name, role_title, password_hash, is_demo, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)
         ON CONFLICT (id) DO UPDATE
         SET email = EXCLUDED.email,
             full_name = EXCLUDED.full_name,
             role_title = EXCLUDED.role_title,
             password_hash = EXCLUDED.password_hash,
             is_demo = TRUE,
             updated_at = EXCLUDED.updated_at`,
        [u.id, u.email, u.fullName, u.roleTitle, passwordHash, now, now]
      );
    }

    // 2. Entreprise A: Atelier Digital Express (XAF)
    const cmpAtelierId = 'cmp_demo_atelier';
    await tx.execute(
      `INSERT INTO companies (
        id, owner_id, name, slug, sector, currency, support_email, support_phone,
        ticket_prefix, plan, plan_status, next_billing_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (id) DO UPDATE
      SET name = EXCLUDED.name,
          plan = EXCLUDED.plan,
          plan_status = EXCLUDED.plan_status,
          currency = EXCLUDED.currency,
          ticket_prefix = EXCLUDED.ticket_prefix,
          updated_at = EXCLUDED.updated_at`,
      [
        cmpAtelierId,
        'usr_demo_atelier_admin',
        'Atelier Digital Express',
        'atelier-digital-express',
        'E-commerce & Logistique Omnicanale',
        'XAF',
        'support@atelierdigital.cm',
        '+237 6 70 00 11 22',
        'ADE',
        'pro',
        'active',
        new Date(Date.now() + 30 * 86400_000).toISOString(),
        minutesAgo(14400),
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
       VALUES ('mem_demo_ade_1', $1, 'usr_demo_atelier_admin', 'owner', 'Ariel Christ', 'demo.admin@replydesk.app', $2)
       ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'owner'`,
      [cmpAtelierId, minutesAgo(14400)]
    );
    await tx.execute(
      `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
       VALUES ('mem_demo_ade_2', $1, 'usr_demo_atelier_agent', 'agent', 'Sarah Kamga', 'demo.agent@replydesk.app', $2)
       ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'agent'`,
      [cmpAtelierId, minutesAgo(12000)]
    );

    // 3. Entreprise B: Sahel Logistics & Tech (XOF)
    const cmpSahelId = 'cmp_demo_sahel';
    await tx.execute(
      `INSERT INTO companies (
        id, owner_id, name, slug, sector, currency, support_email, support_phone,
        ticket_prefix, plan, plan_status, next_billing_at, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (id) DO UPDATE
      SET name = EXCLUDED.name,
          plan = EXCLUDED.plan,
          plan_status = EXCLUDED.plan_status,
          currency = EXCLUDED.currency,
          ticket_prefix = EXCLUDED.ticket_prefix,
          updated_at = EXCLUDED.updated_at`,
      [
        cmpSahelId,
        'usr_demo_sahel_admin',
        'Sahel Logistics & Tech',
        'sahel-logistics-tech',
        'Fintech & Services Cloud',
        'XOF',
        'support@saheltech.sn',
        '+221 33 800 12 34',
        'SLT',
        'enterprise',
        'active',
        new Date(Date.now() + 45 * 86400_000).toISOString(),
        minutesAgo(20000),
        now,
      ]
    );

    await tx.execute(
      `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
       VALUES ('mem_demo_slt_1', $1, 'usr_demo_sahel_admin', 'owner', 'Ibrahim Traoré', 'demo.sahel@replydesk.app', $2)
       ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'owner'`,
      [cmpSahelId, minutesAgo(20000)]
    );
    await tx.execute(
      `INSERT INTO company_members (id, company_id, user_id, role, member_name, member_email, created_at)
       VALUES ('mem_demo_slt_2', $1, 'usr_demo_sahel_agent', 'agent', 'Fatou Diallo', 'demo.sahel.agent@replydesk.app', $2)
       ON CONFLICT (company_id, user_id) DO UPDATE SET role = 'agent'`,
      [cmpSahelId, minutesAgo(18000)]
    );

    // Seed canned responses for both companies
    await seedDefaultCannedResponses(cmpAtelierId, tx);
    await seedDefaultCannedResponses(cmpSahelId, tx);

    // Seed custom Canned responses for Sahel Tech
    await tx.execute(
      `INSERT INTO canned_responses (id, company_id, title, shortcut, body, created_at)
       VALUES ('tpl_slt_wave', $1, 'Instructions Wave Sénégal', '/wave', 'Paiement Wave instantané disponible au numéro marchand Sahel Tech 77 000 00 00.', $2)
       ON CONFLICT (id) DO NOTHING`,
      [cmpSahelId, now]
    );

    // 4. Seed clients for Atelier Digital
    const adeClients = [
      {
        id: 'cli_ade_1',
        name: 'Nadège Mballa',
        email: 'nadege.mballa@kmerlogistics.cm',
        phone: '+237 6 99 41 22 10',
        org: 'Kmer Logistics SARL',
        channel: 'whatsapp',
        status: 'vip',
        notes: 'Grand compte logistique Afrique centrale',
      },
      {
        id: 'cli_ade_2',
        name: 'Karim Diallo',
        email: 'k.diallo@novapay-afrique.com',
        phone: '+221 77 540 18 90',
        org: 'NovaPay Afrique',
        channel: 'email',
        status: 'active',
        notes: 'Responsable passerelle marchande',
      },
      {
        id: 'cli_ade_3',
        name: 'Claire Fontaine',
        email: 'claire@maisonfontaine.fr',
        phone: '+33 6 42 88 19 04',
        org: 'Maison Fontaine',
        channel: 'web',
        status: 'active',
        notes: 'Boutique mode & maroquinerie',
      },
      {
        id: 'cli_ade_4',
        name: 'Samuel Kouassi',
        email: 'samuel.kouassi@ivoiretransit.ci',
        phone: '+225 07 88 12 45 30',
        org: 'Ivoire Transit',
        channel: 'phone',
        status: 'vip',
        notes: 'Demande hotline VIP',
      },
    ];

    for (const c of adeClients) {
      await tx.execute(
        `INSERT INTO clients (id, company_id, full_name, email, phone, organization, preferred_channel, status, notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING`,
        [c.id, cmpAtelierId, c.name, c.email, c.phone, c.org, c.channel, c.status, c.notes, minutesAgo(5000), minutesAgo(30)]
      );
    }

    // 5. Seed clients for Sahel Logistics & Tech (distinct clients!)
    const sltClients = [
      {
        id: 'cli_slt_1',
        name: 'Ousmane Sow',
        email: 'ousmane.sow@dakarexpress.sn',
        phone: '+221 78 123 45 67',
        org: 'Dakar Express Transports',
        channel: 'whatsapp',
        status: 'vip',
        notes: 'Flotte 35 camions frigorifiques · Sénégal - Mali',
      },
      {
        id: 'cli_slt_2',
        name: 'Awa Ndiaye',
        email: 'awa.ndiaye@baobab-distribution.sn',
        phone: '+221 70 987 65 43',
        org: 'Baobab Distribution',
        channel: 'email',
        status: 'active',
        notes: 'Centrale d’achats grossiste Dakar',
      },
      {
        id: 'cli_slt_3',
        name: 'Mamadou Cissé',
        email: 'm.cisse@bamakofreight.ml',
        phone: '+223 66 11 22 33',
        org: 'Bamako Freight Hub',
        channel: 'web',
        status: 'active',
        notes: 'Plateforme fret transfrontalier',
      },
    ];

    for (const c of sltClients) {
      await tx.execute(
        `INSERT INTO clients (id, company_id, full_name, email, phone, organization, preferred_channel, status, notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING`,
        [c.id, cmpSahelId, c.name, c.email, c.phone, c.org, c.channel, c.status, c.notes, minutesAgo(6000), minutesAgo(45)]
      );
    }

    // 6. Conversations & Messages Atelier Digital
    await tx.execute(
      `INSERT INTO conversations (id, company_id, client_id, assigned_user_id, channel, subject, status, priority, unread_count, last_message_preview, last_message_at, created_at)
       VALUES
       ('conv_ade_1', $1, 'cli_ade_1', 'usr_demo_atelier_admin', 'whatsapp', 'Renouvellement annuel abonnement Pro LEGIW', 'open', 'high', 1, 'Paiement MTN MoMo validé côté client.', $2, $3),
       ('conv_ade_2', $1, 'cli_ade_2', 'usr_demo_atelier_agent', 'email', 'Ajout de 4 licences conseillers NovaPay', 'pending', 'normal', 0, 'Emails des conseillers transmis.', $4, $5),
       ('conv_ade_3', $1, 'cli_ade_3', 'usr_demo_atelier_admin', 'web', 'Incident synchronisation webhook commandes', 'open', 'urgent', 2, 'Erreur 502 détectée sur passerelle.', $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [cmpAtelierId, minutesAgo(10), minutesAgo(120), minutesAgo(50), minutesAgo(300), minutesAgo(15), minutesAgo(80)]
    );

    await tx.execute(
      `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
       VALUES
       ('msg_ade_1_1', $1, 'conv_ade_1', 'client', 'Nadège Mballa', null, 'reply', 'Bonjour Ariel, nous venons de lancer le règlement MTN MoMo pour notre équipe.', $2),
       ('msg_ade_1_2', $1, 'conv_ade_1', 'agent', 'Ariel Christ', 'usr_demo_atelier_admin', 'reply', 'Bonjour Nadège, bien reçu ! Rapprochement en cours.', $3),
       ('msg_ade_2_1', $1, 'conv_ade_2', 'client', 'Karim Diallo', null, 'reply', 'Pouvez-vous valider les accès de nos nouveaux collaborateurs ?', $4),
       ('msg_ade_3_1', $1, 'conv_ade_3', 'client', 'Claire Fontaine', null, 'reply', 'Les commandes passées ce matin n''apparaissent plus en temps réel.', $5)
       ON CONFLICT (id) DO NOTHING`,
      [cmpAtelierId, minutesAgo(120), minutesAgo(10), minutesAgo(300), minutesAgo(80)]
    );

    // 7. Conversations & Messages Sahel Tech
    await tx.execute(
      `INSERT INTO conversations (id, company_id, client_id, assigned_user_id, channel, subject, status, priority, unread_count, last_message_preview, last_message_at, created_at)
       VALUES
       ('conv_slt_1', $1, 'cli_slt_1', 'usr_demo_sahel_admin', 'whatsapp', 'Intégration API géolocalisation flotte Dakar', 'open', 'urgent', 1, 'Tokens de production générés sous Wave.', $2, $3),
       ('conv_slt_2', $1, 'cli_slt_2', 'usr_demo_sahel_agent', 'email', 'Ouverture ligne de crédit distribution Baobab', 'pending', 'normal', 0, 'Dossier transmis au comité financier.', $4, $5),
       ('conv_slt_3', $1, 'cli_slt_3', 'usr_demo_sahel_agent', 'web', 'Audit exports fret Bamako - Dakar', 'resolved', 'low', 0, 'Rapport mensuel exporté avec succès.', $6, $7)
       ON CONFLICT (id) DO NOTHING`,
      [cmpSahelId, minutesAgo(20), minutesAgo(180), minutesAgo(60), minutesAgo(400), minutesAgo(300), minutesAgo(900)]
    );

    await tx.execute(
      `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
       VALUES
       ('msg_slt_1_1', $1, 'conv_slt_1', 'client', 'Ousmane Sow', null, 'reply', 'Bonjour Ibrahim, nous avons besoin des endpoints pour 35 camions.', $2),
       ('msg_slt_1_2', $1, 'conv_slt_1', 'agent', 'Ibrahim Traoré', 'usr_demo_sahel_admin', 'reply', 'Bonjour Ousmane, la documentation et vos identifiants Sandbox sont actifs.', $3),
       ('msg_slt_2_1', $1, 'conv_slt_2', 'client', 'Awa Ndiaye', null, 'reply', 'Bonjour Fatou, où en est le dossier de paiement Wave pour nos grossistes ?', $4),
       ('msg_slt_3_1', $1, 'conv_slt_3', 'client', 'Mamadou Cissé', null, 'reply', 'Merci beaucoup, les exports correspondent exactement au format demandé.', $5)
       ON CONFLICT (id) DO NOTHING`,
      [cmpSahelId, minutesAgo(180), minutesAgo(20), minutesAgo(400), minutesAgo(300)]
    );

    // 8. Tickets Atelier Digital
    await tx.execute(
      `INSERT INTO tickets (id, company_id, reference, client_id, conversation_id, assigned_user_id, title, description, category, priority, status, resolution_note, due_date, created_at, updated_at)
       VALUES
       ('tkt_ade_1', $1, '#ADE-1001', 'cli_ade_3', 'conv_ade_3', 'usr_demo_atelier_admin', 'Incident synchronisation webhook commandes', 'Vérification du payload et des timeouts de l''endpoint partenaire.', 'support', 'urgent', 'in_progress', '', $2, $3, $4),
       ('tkt_ade_2', $1, '#ADE-1002', 'cli_ade_1', 'conv_ade_1', 'usr_demo_atelier_agent', 'Rapprochement SasPay MTN MoMo Kmer Logistics', 'Confirmation du débit marchand et émission de la facture acquittée.', 'billing', 'high', 'new', '', $5, $6, $7),
       ('tkt_ade_3', $1, '#ADE-1003', 'cli_ade_2', 'conv_ade_2', 'usr_demo_atelier_agent', 'Provisionnement de 4 accès agents NovaPay', 'Génération des invitations sécurisées.', 'account', 'normal', 'waiting_client', '', $8, $9, $10),
       ('tkt_ade_4', $1, '#ADE-1004', 'cli_ade_4', null, 'usr_demo_atelier_admin', 'Configuration assistance téléphonique prioritaire', 'Attribution de la file dédiée VIP.', 'support', 'low', 'resolved', 'Ligne directe configurée.', $11, $12, $13)
       ON CONFLICT (id) DO NOTHING`,
      [
        cmpAtelierId,
        new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
        minutesAgo(80),
        minutesAgo(15),
        new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
        minutesAgo(120),
        minutesAgo(10),
        new Date(Date.now() + 172800_000).toISOString().slice(0, 10),
        minutesAgo(300),
        minutesAgo(50),
        new Date().toISOString().slice(0, 10),
        minutesAgo(800),
        minutesAgo(400),
      ]
    );

    // 9. Tickets Sahel Tech (complètement distincts!)
    await tx.execute(
      `INSERT INTO tickets (id, company_id, reference, client_id, conversation_id, assigned_user_id, title, description, category, priority, status, resolution_note, due_date, created_at, updated_at)
       VALUES
       ('tkt_slt_1', $1, '#SLT-1001', 'cli_slt_1', 'conv_slt_1', 'usr_demo_sahel_admin', 'Intégration API de télémétrie Dakar Express', 'Validation des requêtes géolocalisation et contrôle des quotas d''appels.', 'support', 'urgent', 'in_progress', '', $2, $3, $4),
       ('tkt_slt_2', $1, '#SLT-1002', 'cli_slt_2', 'conv_slt_2', 'usr_demo_sahel_agent', 'Validation passerelle Wave Mobile Money grossistes', 'Revue du protocole de notification push Wave.', 'billing', 'high', 'waiting_client', '', $5, $6, $7),
       ('tkt_slt_3', $1, '#SLT-1003', 'cli_slt_3', 'conv_slt_3', 'usr_demo_sahel_agent', 'Validation conformité exports douaniers fret', 'Vérification des taux de change et horodatages UTC.', 'feature', 'normal', 'resolved', 'Export validé selon le standard douanier UEMOA.', $8, $9, $10)
       ON CONFLICT (id) DO NOTHING`,
      [
        cmpSahelId,
        new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
        minutesAgo(180),
        minutesAgo(20),
        new Date(Date.now() + 172800_000).toISOString().slice(0, 10),
        minutesAgo(400),
        minutesAgo(60),
        new Date().toISOString().slice(0, 10),
        minutesAgo(900),
        minutesAgo(300),
      ]
    );

    // Synchronize ticket sequence counters
    await tx.execute(
      'UPDATE companies SET ticket_seq = GREATEST(ticket_seq, 4) WHERE id = $1',
      [cmpAtelierId]
    );
    await tx.execute(
      'UPDATE companies SET ticket_seq = GREATEST(ticket_seq, 3) WHERE id = $1',
      [cmpSahelId]
    );

    // 10. Transactions SasPay Sandbox & Subscriptions
    // Atelier Digital (XAF)
    await tx.execute(
      `INSERT INTO subscriptions (
        id, company_id, user_id, plan_id, status, saspay_session_id, saspay_tx_id,
        reference, amount, currency, paid_at, starts_at, ends_at, created_at, updated_at
      ) VALUES (
        'sub_demo_ade', $1, 'usr_demo_atelier_admin', 'pro', 'active', 'cs_demo_ade_sub',
        'sp_tx_demo_ade_01', 'SP-DEMO-ADE-01', 15000, 'XAF', $2, $2, $3, $4, $4
      ) ON CONFLICT (id) DO NOTHING`,
      [
        cmpAtelierId,
        minutesAgo(14000),
        new Date(Date.now() + 30 * 86400_000).toISOString(),
        minutesAgo(14000),
      ]
    );

    await tx.execute(
      `INSERT INTO saspay_transactions (
        id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
        saspay_tx_id, checkout_url, tx_type, client_id, conversation_id, plan_id,
        description, amount, currency, country, payment_method, operator_label,
        ussd_code, customer_phone, customer_email, status, mode, failure_reason,
        paid_at, subscription_start_at, subscription_end_at, raw_payload, created_at, updated_at
      ) VALUES
      (
        'tx_demo_ade_1', $1, 'usr_demo_atelier_admin', 'SP-DEMO-ADE-01', 'SASPAY_TX_ADE_01',
        'cs_demo_ade_sub', 'sp_tx_demo_ade_01', 'https://sandbox-api.saspay.me/checkout/cs_demo_ade_sub',
        'subscription', null, null, 'pro', 'Abonnement Pro LEGIW (Sandbox)',
        15000, 'XAF', 'CM', 'mtn_momo', 'MTN Mobile Money', '*126#',
        '+237 6 70 00 11 22', 'demo.admin@replydesk.app', 'succeeded', 'sandbox', '',
        $2, $2, $3, '{"sandbox":true}', $4, $4
      ),
      (
        'tx_demo_ade_2', $1, 'usr_demo_atelier_admin', 'SP-DEMO-ADE-02', 'SASPAY_TX_ADE_02',
        'cs_demo_ade_cli', '', 'https://sandbox-api.saspay.me/checkout/cs_demo_ade_cli',
        'client_payment', 'cli_ade_1', 'conv_ade_1', '', 'Facture prestation support Kmer Logistics',
        25000, 'XAF', 'CM', 'orange_money', 'Orange Money', '#150*50#',
        '+237 6 99 41 22 10', 'nadege.mballa@kmerlogistics.cm', 'pending', 'sandbox', '',
        null, null, null, '{"sandbox":true}', $5, $5
      ) ON CONFLICT (id) DO NOTHING`,
      [
        cmpAtelierId,
        minutesAgo(14000),
        new Date(Date.now() + 30 * 86400_000).toISOString(),
        minutesAgo(14000),
        minutesAgo(30),
      ]
    );

    // Sahel Tech (XOF)
    await tx.execute(
      `INSERT INTO subscriptions (
        id, company_id, user_id, plan_id, status, saspay_session_id, saspay_tx_id,
        reference, amount, currency, paid_at, starts_at, ends_at, created_at, updated_at
      ) VALUES (
        'sub_demo_slt', $1, 'usr_demo_sahel_admin', 'enterprise', 'active', 'cs_demo_slt_sub',
        'sp_tx_demo_slt_01', 'SP-DEMO-SLT-01', 45000, 'XOF', $2, $2, $3, $4, $4
      ) ON CONFLICT (id) DO NOTHING`,
      [
        cmpSahelId,
        minutesAgo(19000),
        new Date(Date.now() + 45 * 86400_000).toISOString(),
        minutesAgo(19000),
      ]
    );

    await tx.execute(
      `INSERT INTO saspay_transactions (
        id, company_id, user_id, reference, provider_tx_id, checkout_session_id,
        saspay_tx_id, checkout_url, tx_type, client_id, conversation_id, plan_id,
        description, amount, currency, country, payment_method, operator_label,
        ussd_code, customer_phone, customer_email, status, mode, failure_reason,
        paid_at, subscription_start_at, subscription_end_at, raw_payload, created_at, updated_at
      ) VALUES
      (
        'tx_demo_slt_1', $1, 'usr_demo_sahel_admin', 'SP-DEMO-SLT-01', 'SASPAY_TX_SLT_01',
        'cs_demo_slt_sub', 'sp_tx_demo_slt_01', 'https://sandbox-api.saspay.me/checkout/cs_demo_slt_sub',
        'subscription', null, null, 'enterprise', 'Abonnement Entreprise LEGIW (Sandbox)',
        45000, 'XOF', 'SN', 'wave', 'Wave Mobile', 'App Wave',
        '+221 33 800 12 34', 'demo.sahel@replydesk.app', 'succeeded', 'sandbox', '',
        $2, $2, $3, '{"sandbox":true}', $4, $4
      ),
      (
        'tx_demo_slt_2', $1, 'usr_demo_sahel_admin', 'SP-DEMO-SLT-02', 'SASPAY_TX_SLT_02',
        'cs_demo_slt_wave', 'sp_tx_demo_slt_02', 'https://sandbox-api.saspay.me/checkout/cs_demo_slt_wave',
        'client_payment', 'cli_slt_2', 'conv_slt_2', '', 'Paiement Wave Baobab Distribution',
        32000, 'XOF', 'SN', 'wave', 'Wave Mobile', 'App Wave',
        '+221 70 987 65 43', 'awa.ndiaye@baobab-distribution.sn', 'succeeded', 'sandbox', '',
        $5, null, null, '{"sandbox":true}', $6, $6
      ) ON CONFLICT (id) DO NOTHING`,
      [
        cmpSahelId,
        minutesAgo(19000),
        new Date(Date.now() + 45 * 86400_000).toISOString(),
        minutesAgo(19000),
        minutesAgo(40),
        minutesAgo(50),
      ]
    );

    await logActivity(cmpAtelierId, 'Ariel Christ', 'workspace_seeded', 'Atelier Digital Express initialisé', tx);
    await logActivity(cmpSahelId, 'Ibrahim Traoré', 'workspace_seeded', 'Sahel Logistics & Tech initialisé', tx);

    return { atelierId: cmpAtelierId, sahelId: cmpSahelId };
  };

  if (client) {
    return runner(client);
  }
  return db.withTransaction(runner);
}
