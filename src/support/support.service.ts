import { permissionsFor } from '../staff/staff-permissions';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import type { UserSession } from '../lib/data/interfaces';
import {
  CreateDirectMessageDto,
  CreateSupportTicketDto,
  CreateTicketMessageDto,
  UpdateSupportTicketDto,
} from './dto/support.dto';

type TicketRow = {
  id: string;
  ticket_code: string;
  opened_by: string;
  subject: string;
  description: string | null;
  status: string;
  assigned_to: string | null;
  opened_at: Date;
  resolved_at: Date | null;
  requester: string;
};

@Injectable()
export class SupportService {
  constructor(private readonly databaseService: DatabaseService) {}

  private async canManage(user: UserSession) {
    return (await permissionsFor(this.databaseService, user)).includes(
      'manage_support_tickets',
    );
  }

  async ticketAssignees() {
    const result = await this.databaseService.getClient().query(
      `SELECT id, concat_ws(' ', firstname, lastname) AS name FROM user_admins WHERE NOT is_banned
       UNION ALL
       SELECT s.id, concat_ws(' ', s.firstname, s.lastname) AS name FROM user_staffs s
       JOIN staff_roles r ON r.name = s.position
       WHERE NOT s.is_banned AND r.is_active AND 'manage_support_tickets' = ANY(r.permissions)
       ORDER BY name`,
    );
    return result.rows;
  }

  async listTickets(user: UserSession) {
    const client = this.databaseService.getClient();
    const params: string[] = [];
    const manager = await this.canManage(user);
    const visibility = manager ? '' : 'WHERE t.opened_by = $1';
    if (!manager) params.push(user.id);

    const result = await client.query<TicketRow>(
      `
        SELECT t.*,
          COALESCE((
            SELECT CONCAT_WS(' ', u.firstname, u.lastname)
            FROM (
              SELECT id, firstname, lastname FROM user_admins
              UNION ALL
              SELECT id, firstname, lastname FROM user_staffs
              UNION ALL
              SELECT id, firstname, lastname FROM user_professors
            ) u
            WHERE u.id = t.opened_by
          ), 'Unknown user') AS requester
        FROM support_tickets t
        ${visibility}
        ORDER BY t.opened_at DESC
      `,
      params,
    );

    return Promise.all(result.rows.map((ticket) => this.toTicket(ticket)));
  }

  async createTicket(user: UserSession, dto: CreateSupportTicketDto) {
    const client = this.databaseService.getClient();
    const result = await client.query<TicketRow>(
      `
        INSERT INTO support_tickets
          (ticket_code, opened_by, subject, description)
        VALUES (
          CONCAT('ARIS-', TO_CHAR(NOW(), 'YYYYMMDDHH24MISS'), '-',
            SUBSTRING(REPLACE(gen_random_uuid()::text, '-', ''), 1, 6)),
          $1, $2, $3
        )
        RETURNING *,
          COALESCE((
            SELECT CONCAT_WS(' ', u.firstname, u.lastname)
            FROM (
              SELECT id, firstname, lastname FROM user_admins
              UNION ALL
              SELECT id, firstname, lastname FROM user_staffs
              UNION ALL
              SELECT id, firstname, lastname FROM user_professors
            ) u WHERE u.id = opened_by
          ), 'Unknown user') AS requester
      `,
      [user.id, dto.subject.trim(), dto.description.trim()],
    );
    return this.toTicket(result.rows[0]);
  }

  async updateTicket(
    user: UserSession,
    ticketId: string,
    dto: UpdateSupportTicketDto,
  ) {
    if (!(await this.canManage(user))) {
      throw new ForbiddenException('Ticket management permission required.');
    }

    if (
      dto.assignedTo &&
      !(await this.ticketAssignees()).some(
        (person) => person.id === dto.assignedTo,
      )
    ) {
      throw new ForbiddenException('Choose an active ticket manager.');
    }

    const result = await this.databaseService.getClient().query<TicketRow>(
      `
        UPDATE support_tickets
        SET status = COALESCE($2::ticket_status, status),
            assigned_to = CASE WHEN $4 THEN $3::uuid ELSE assigned_to END,
            resolved_at = CASE
              WHEN $2 IS NULL THEN resolved_at
              WHEN $2 IN ('resolved', 'closed') THEN COALESCE(resolved_at, NOW())
              ELSE NULL
            END
        WHERE id = $1
        RETURNING *,
          COALESCE((
            SELECT CONCAT_WS(' ', u.firstname, u.lastname)
            FROM (
              SELECT id, firstname, lastname FROM user_admins
              UNION ALL
              SELECT id, firstname, lastname FROM user_staffs
              UNION ALL
              SELECT id, firstname, lastname FROM user_professors
            ) u WHERE u.id = opened_by
          ), 'Unknown user') AS requester
      `,
      [
        ticketId,
        dto.status ?? null,
        dto.assignedTo ?? null,
        dto.assignedTo !== undefined,
      ],
    );
    if (!result.rows[0]) throw new NotFoundException('Ticket not found.');
    return this.toTicket(result.rows[0]);
  }

  async addMessage(
    user: UserSession,
    ticketId: string,
    dto: CreateTicketMessageDto,
  ) {
    const client = this.databaseService.getClient();
    const ticket = await client.query<{ opened_by: string; status: string }>(
      'SELECT opened_by, status FROM support_tickets WHERE id = $1',
      [ticketId],
    );
    const target = ticket.rows[0];
    if (!target) throw new NotFoundException('Ticket not found.');
    const manager = await this.canManage(user);
    if (!manager && target.opened_by !== user.id) {
      throw new ForbiddenException('You can only reply to your own tickets.');
    }
    if (target.status === 'closed') {
      throw new ForbiddenException('Reopen the ticket before replying.');
    }

    const message = await client.query(
      `
        INSERT INTO support_ticket_messages (ticket_id, author_id, author_role, body)
        VALUES ($1, $2, $3, $4)
        RETURNING id, author_role, body, created_at
      `,
      [ticketId, user.id, manager ? user.role : 'requester', dto.body.trim()],
    );
    return {
      id: message.rows[0].id,
      author: message.rows[0].author_role,
      text: message.rows[0].body,
      time: message.rows[0].created_at,
    };
  }

  // --- DIRECT MESSAGES (STAFF & PROFESSORS) ---
  async getContacts() {
    const client = this.databaseService.getClient();
    const result = await client.query(`
      SELECT id, employee_id,
             CONCAT_WS(' ', firstname, lastname) AS name,
             firstname, lastname, email,
             COALESCE(department, 'Unassigned') AS department,
             COALESCE(position, 'Faculty') AS position,
             avatar_url,
             'professor' AS role
        FROM user_professors
       WHERE is_banned = FALSE
      UNION ALL
      SELECT id, employee_id,
             CONCAT_WS(' ', firstname, lastname) AS name,
             firstname, lastname, email,
             COALESCE(department, 'General Staff') AS department,
             COALESCE(position, 'Staff') AS position,
             avatar_url,
             'staff' AS role
        FROM user_staffs
       WHERE is_banned = FALSE
       ORDER BY role ASC, name ASC
    `);
    return result.rows;
  }

  async listMessages(user: UserSession, recipientId?: string) {
    const client = this.databaseService.getClient();
    let query = `
      SELECT m.*,
        m.created_at AS time
      FROM direct_messages m
    `;
    const params: string[] = [];

    if (recipientId) {
      query += `
        WHERE (m.sender_id = $1 AND m.recipient_id = $2)
           OR (m.sender_id = $2 AND m.recipient_id = $1)
        ORDER BY m.created_at ASC
      `;
      params.push(user.id, recipientId);
    } else {
      query += `
        WHERE m.sender_id = $1 OR m.recipient_id = $1
        ORDER BY m.created_at DESC
      `;
      params.push(user.id);
    }

    const result = await client.query(query, params);
    return result.rows;
  }

  async sendMessage(user: UserSession, dto: CreateDirectMessageDto) {
    const client = this.databaseService.getClient();

    const senderRes = await client.query(
      `
        SELECT CONCAT_WS(' ', firstname, lastname) AS name
        FROM (
          SELECT id, firstname, lastname FROM user_admins
          UNION ALL
          SELECT id, firstname, lastname FROM user_staffs
          UNION ALL
          SELECT id, firstname, lastname FROM user_professors
        ) u
        WHERE u.id = $1
      `,
      [user.id],
    );
    const senderName =
      senderRes.rows[0]?.name ||
      (user.role === 'admin' ? 'Administrator' : 'Staff');

    let recipientName = dto.recipientName;
    if (!recipientName) {
      const recipientRes = await client.query(
        `
          SELECT CONCAT_WS(' ', firstname, lastname) AS name
          FROM (
            SELECT id, firstname, lastname FROM user_admins
            UNION ALL
            SELECT id, firstname, lastname FROM user_staffs
            UNION ALL
            SELECT id, firstname, lastname FROM user_professors
          ) u
          WHERE u.id = $1
        `,
        [dto.recipientId],
      );
      recipientName = recipientRes.rows[0]?.name || 'Recipient';
    }

    const result = await client.query(
      `
        INSERT INTO direct_messages
          (sender_id, sender_role, sender_name, recipient_id, recipient_role, recipient_name, subject, body)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *, created_at AS time
      `,
      [
        user.id,
        user.role,
        senderName,
        dto.recipientId,
        dto.recipientRole,
        recipientName,
        dto.subject?.trim() || null,
        dto.body.trim(),
      ],
    );

    return result.rows[0];
  }

  async markAsRead(user: UserSession, messageId: string) {
    const client = this.databaseService.getClient();
    await client.query(
      `UPDATE direct_messages SET is_read = TRUE WHERE id = $1 AND recipient_id = $2`,
      [messageId, user.id],
    );
    return { ok: true };
  }

  private async toTicket(ticket: TicketRow) {
    const messages = await this.databaseService.getClient().query(
      `
        SELECT id, author_role, body, created_at
        FROM support_ticket_messages
        WHERE ticket_id = $1
        ORDER BY created_at ASC
      `,
      [ticket.id],
    );
    return {
      id: ticket.id,
      code: ticket.ticket_code,
      title: ticket.subject,
      requester: ticket.requester,
      assignedTo: ticket.assigned_to,
      status: this.titleCase(
        ticket.status === 'in_progress' ? 'In Progress' : ticket.status,
      ),
      createdAt: ticket.opened_at,
      description: ticket.description,
      messages: messages.rows.map((message) => ({
        id: message.id,
        author: message.author_role,
        text: message.body,
        time: message.created_at,
      })),
    };
  }

  private titleCase(value: string) {
    return value
      .replace(/_/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}
