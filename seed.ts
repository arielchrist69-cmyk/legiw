import { db, generateId, logActivity, nowIso } from './db.ts';
import type { DbClient } from './db.ts';

function minutesAgo(mins: number): string {
  return new Date(Date.now() - mins * 60_000).toISOString();
}

export async function seedDefaultCannedResponses(
  companyId: string,
  client?: DbClient
): Promise<void> {
  const runInsert = async (tx: DbClient) => {
    await tx.execute(
      "SELECT pg_advisory_xact_lock(hashtextextended('seed_canned:' || $1, 0))",
      [companyId]
    );
    const row = await tx.queryOne<{ c: number }>(
      'SELECT COUNT(*)::int AS c FROM canned_responses WHERE company_id = $1',
      [companyId]
    );
    if ((row?.c ?? 0) > 0) return;

    const sql =
      'INSERT INTO canned_responses (id, company_id, title, shortcut, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)';
    const now = nowIso();

    await tx.execute(sql, [
      generateId('tpl'),
      companyId,
      'Accusé de réception',
      '/bonjour',
      "Bonjour ! Nous avons bien reçu votre demande et nous l'analysons immédiatement.",
      now,
    ]);
    await tx.execute(sql, [
      generateId('tpl'),
      companyId,
      'Escalade technique',
      '/tech',
      'Votre demande a été transmise à notre équipe technique. Nous revenons vers vous sous peu avec une mise à jour.',
      now,
    ]);
    await tx.execute(sql, [
      generateId('tpl'),
      companyId,
      'Lien paiement Mobile Money',
      '/saspay',
      'Vous pouvez finaliser le règlement en toute sécurité via SasPay Mobile Money (MTN MoMo, Orange Money ou Wave).',
      now,
    ]);
    await tx.execute(sql, [
      generateId('tpl'),
      companyId,
      'Confirmation de clôture',
      '/resolu',
      'Tout est désormais résolu de notre côté. Pouvez-vous confirmer que cela fonctionne correctement pour vous ?',
      now,
    ]);
  };

  if (client) {
    await runInsert(client);
  } else {
    await db.withTransaction(runInsert);
  }
}

export async function seedSampleWorkspaceData(
  companyId: string,
  userId: string,
  agentName: string
): Promise<void> {
  await db.withTransaction(async (tx) => {
    await seedDefaultCannedResponses(companyId, tx);

    const existingClients = await tx.queryOne<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM clients WHERE company_id = $1',
      [companyId]
    );

    if ((existingClients?.count ?? 0) > 0) {
      return;
    }

    const c1 = generateId('cli');
    const c2 = generateId('cli');
    const c3 = generateId('cli');
    const c4 = generateId('cli');
    const c5 = generateId('cli');

    const insertClientSql = `INSERT INTO clients (id, company_id, full_name, email, phone, organization, preferred_channel, status, notes, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`;

    await tx.execute(insertClientSql, [
      c1,
      companyId,
      'Nadège Mballa',
      'nadege.mballa@kmerlogistics.cm',
      '+237 6 99 41 22 10',
      'Kmer Logistics SARL',
      'whatsapp',
      'vip',
      'Compte entreprise prioritaire · Facturation mensuelle SasPay',
      minutesAgo(4200),
      minutesAgo(12),
    ]);
    await tx.execute(insertClientSql, [
      c2,
      companyId,
      'Karim Diallo',
      'k.diallo@novapay-afrique.com',
      '+221 77 540 18 90',
      'NovaPay Afrique',
      'email',
      'active',
      'Responsable intégration technique',
      minutesAgo(3100),
      minutesAgo(45),
    ]);
    await tx.execute(insertClientSql, [
      c3,
      companyId,
      'Claire Fontaine',
      'claire@maisonfontaine.fr',
      '+33 6 42 88 19 04',
      'Maison Fontaine',
      'web',
      'active',
      'Boutique e-commerce mode & accessoires',
      minutesAgo(2000),
      minutesAgo(90),
    ]);
    await tx.execute(insertClientSql, [
      c4,
      companyId,
      'Samuel Kouassi',
      'samuel.kouassi@ivoiretransit.ci',
      '+225 07 88 12 45 30',
      'Ivoire Transit',
      'phone',
      'vip',
      'Demande suivi SLA sous 2h',
      minutesAgo(1500),
      minutesAgo(180),
    ]);
    await tx.execute(insertClientSql, [
      c5,
      companyId,
      'Aminata Traoré',
      'aminata@studiohorizon.ml',
      '+223 76 11 45 89',
      'Studio Horizon',
      'whatsapp',
      'active',
      'Nouveau client onboardé cette semaine',
      minutesAgo(500),
      minutesAgo(300),
    ]);

    const conv1 = generateId('conv');
    const conv2 = generateId('conv');
    const conv3 = generateId('conv');
    const conv4 = generateId('conv');

    const insertConvSql = `INSERT INTO conversations (id, company_id, client_id, assigned_user_id, channel, subject, status, priority, unread_count, last_message_preview, last_message_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`;

    await tx.execute(insertConvSql, [
      conv1,
      companyId,
      c1,
      userId,
      'whatsapp',
      'Confirmation renouvellement abonnement mensuel',
      'open',
      'high',
      1,
      "Bonjour, nous venons d'effectuer le règlement via MTN MoMo, pouvez-vous confirmer ?",
      minutesAgo(8),
      minutesAgo(95),
    ]);
    await tx.execute(insertConvSql, [
      conv2,
      companyId,
      c2,
      userId,
      'email',
      'Activation accès équipe (4 nouveaux agents)',
      'pending',
      'normal',
      0,
      "Parfait, je vous envoie les adresses email de l'équipe dans l'après-midi.",
      minutesAgo(42),
      minutesAgo(260),
    ]);
    await tx.execute(insertConvSql, [
      conv3,
      companyId,
      c3,
      userId,
      'web',
      'Incident synchronisation webhook commandes',
      'open',
      'urgent',
      2,
      'Les notifications ne remontent plus depuis 09h15 sur notre boutique.',
      minutesAgo(19),
      minutesAgo(65),
    ]);
    await tx.execute(insertConvSql, [
      conv4,
      companyId,
      c5,
      userId,
      'whatsapp',
      'Configuration du préfixe de tickets personnalisé',
      'resolved',
      'low',
      0,
      'Merci beaucoup pour votre réactivité, tout fonctionne parfaitement.',
      minutesAgo(310),
      minutesAgo(720),
    ]);

    const insertMsgSql = `INSERT INTO messages (id, company_id, conversation_id, sender_type, sender_name, sender_user_id, message_type, body, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;

    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv1,
      'client',
      'Nadège Mballa',
      null,
      'reply',
      'Bonjour équipe LEGIW, nous souhaitons renouveler notre formule Pro pour 12 mois.',
      minutesAgo(95),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv1,
      'agent',
      agentName,
      userId,
      'reply',
      'Bonjour Nadège, bien reçu ! Vous pouvez valider le paiement directement via SasPay Mobile Money.',
      minutesAgo(60),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv1,
      'client',
      'Nadège Mballa',
      null,
      'reply',
      "Bonjour, nous venons d'effectuer le règlement via MTN MoMo, pouvez-vous confirmer ?",
      minutesAgo(8),
    ]);

    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv2,
      'client',
      'Karim Diallo',
      null,
      'reply',
      'Pouvez-vous nous indiquer la procédure pour ajouter 4 nouveaux conseillers ?',
      minutesAgo(260),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv2,
      'agent',
      agentName,
      userId,
      'reply',
      "Avec plaisir Karim. Il suffit de partager leurs emails professionnels depuis l'onglet Entreprise.",
      minutesAgo(140),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv2,
      'client',
      'Karim Diallo',
      null,
      'reply',
      "Parfait, je vous envoie les adresses email de l'équipe dans l'après-midi.",
      minutesAgo(42),
    ]);

    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv3,
      'client',
      'Claire Fontaine',
      null,
      'reply',
      'Les notifications ne remontent plus depuis 09h15 sur notre boutique.',
      minutesAgo(19),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv3,
      'agent',
      agentName,
      userId,
      'internal_note',
      'À vérifier avec le pôle technique : certificat TLS du endpoint client renouvelé ce matin.',
      minutesAgo(15),
    ]);

    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv4,
      'client',
      'Aminata Traoré',
      null,
      'reply',
      'Est-il possible de changer le préfixe de nos tickets ?',
      minutesAgo(720),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv4,
      'agent',
      agentName,
      userId,
      'reply',
      'Oui Aminata, vous pouvez le modifier à tout moment dans Entreprise > Paramètres.',
      minutesAgo(450),
    ]);
    await tx.execute(insertMsgSql, [
      generateId('msg'),
      companyId,
      conv4,
      'client',
      'Aminata Traoré',
      null,
      'reply',
      'Merci beaucoup pour votre réactivité, tout fonctionne parfaitement.',
      minutesAgo(310),
    ]);

    const insertTicketSql = `INSERT INTO tickets (id, company_id, reference, client_id, conversation_id, assigned_user_id, title, description, category, priority, status, resolution_note, due_date, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`;

    await tx.execute(insertTicketSql, [
      generateId('tkt'),
      companyId,
      '#RD-1001',
      c3,
      conv3,
      userId,
      'Interruption webhook notifications commandes',
      'Le client ne reçoit plus les événements depuis 09h15. Diagnostic réseau et logs à vérifier en priorité.',
      'support',
      'urgent',
      'in_progress',
      '',
      new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
      minutesAgo(55),
      minutesAgo(15),
    ]);
    await tx.execute(insertTicketSql, [
      generateId('tkt'),
      companyId,
      '#RD-1002',
      c1,
      conv1,
      userId,
      'Validation facture & rapprochement SasPay MTN MoMo',
      'Vérifier la réception du paiement mensuel pour Kmer Logistics SARL et émettre le reçu.',
      'billing',
      'high',
      'new',
      '',
      new Date(Date.now() + 86400_000).toISOString().slice(0, 10),
      minutesAgo(30),
      minutesAgo(8),
    ]);
    await tx.execute(insertTicketSql, [
      generateId('tkt'),
      companyId,
      '#RD-1003',
      c2,
      conv2,
      userId,
      'Provisionnement de 4 licences agents supplémentaires',
      "En attente de la liste des adresses email de l'équipe NovaPay Afrique.",
      'account',
      'normal',
      'waiting_client',
      '',
      new Date(Date.now() + 172800_000).toISOString().slice(0, 10),
      minutesAgo(240),
      minutesAgo(42),
    ]);
    await tx.execute(insertTicketSql, [
      generateId('tkt'),
      companyId,
      '#RD-1004',
      c5,
      conv4,
      userId,
      'Personnalisation préfixe tickets Studio Horizon',
      'Accompagnement du client sur la configuration des paramètres entreprise.',
      'support',
      'low',
      'resolved',
      'Préfixe configuré et validé avec la cliente.',
      new Date().toISOString().slice(0, 10),
      minutesAgo(700),
      minutesAgo(310),
    ]);

    await tx.execute('UPDATE companies SET ticket_seq = GREATEST(ticket_seq, 4) WHERE id = $1', [
      companyId,
    ]);

    await tx.execute(
      `INSERT INTO saspay_transactions (id, company_id, user_id, reference, provider_tx_id, tx_type, client_id, conversation_id, plan_id, description, amount, currency, payment_method, operator_label, ussd_code, customer_phone, customer_email, status, mode, raw_payload, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'client_payment', $6, $7, '', $8, 25000, 'XAF', 'mtn_momo', 'MTN Mobile Money', '*126#', '+237 6 99 41 22 10', 'nadege.mballa@kmerlogistics.cm', 'pending', 'sandbox', '{"sandbox":true}', $9, $10)`,
      [
        generateId('tx'),
        companyId,
        userId,
        `SP-SBX-${Math.floor(1000 + Math.random() * 8999)}`,
        'SASPAY_SBX_SAMPLE01',
        c1,
        conv1,
        'Facture support mensuel — Kmer Logistics SARL',
        minutesAgo(12),
        minutesAgo(12),
      ]
    );

    await logActivity(
      companyId,
      agentName,
      'workspace_seeded',
      'Données initiales de démonstration générées',
      tx
    );
  });
}
