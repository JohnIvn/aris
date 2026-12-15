import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { ErrorHandler, SuccessHandler } from '../lib/utils/handlers';
import { SaveMeetingDto } from './dto/meetings.dto';
import type { UserSession } from '../lib/data/interfaces';

const MANILA_TZ = 'Asia/Manila';
const fmtManilaTime = (d: Date) =>
  d.toLocaleTimeString('en-US', {
    timeZone: MANILA_TZ,
    hour: '2-digit',
    minute: '2-digit',
  });
const fmtManilaDate = (d: Date) =>
  d.toLocaleDateString('en-US', {
    timeZone: MANILA_TZ,
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
const manilaDateKey = (d: Date) =>
  d.toLocaleDateString('en-CA', { timeZone: MANILA_TZ }); // YYYY-MM-DD
const manilaTimeKey = (d: Date) =>
  d.toLocaleTimeString('en-GB', { timeZone: MANILA_TZ, hour12: false }); // HH:MM:SS

@Injectable()
export class MeetingsService {
  constructor(private readonly databaseService: DatabaseService) {}

  private async resolveProfessorId(
    user?: UserSession,
    dtoEmail?: string,
    dtoProfId?: string,
  ): Promise<string | null> {
    const client = this.databaseService.getClient();

    if (user?.id) {
      const res = await client.query(
        'SELECT id FROM user_professors WHERE id = $1 LIMIT 1',
        [user.id],
      );
      if (res.rows.length > 0) return res.rows[0].id;
    }

    if (dtoProfId) {
      const res = await client.query(
        'SELECT id FROM user_professors WHERE id = $1 LIMIT 1',
        [dtoProfId],
      );
      if (res.rows.length > 0) return res.rows[0].id;
    }

    const email = user?.email || dtoEmail;
    if (email) {
      const res = await client.query(
        'SELECT id FROM user_professors WHERE LOWER(email) = LOWER($1) LIMIT 1',
        [email.trim()],
      );
      if (res.rows.length > 0) return res.rows[0].id;
    }

    return null;
  }

  async saveMeeting(user: UserSession, dto: SaveMeetingDto) {
    try {
      const client = this.databaseService.getClient();
      const professorId = await this.resolveProfessorId(
        user,
        dto.user_email,
        dto.professor_id,
      );

      const name =
        dto.name?.trim() || dto.title?.trim() || 'Google Meet Session';
      const meetingCode =
        dto.meeting_code?.trim() || dto.code?.trim() || 'unknown';
      const meetingUrl =
        dto.meeting_url?.trim() ||
        dto.url?.trim() ||
        (meetingCode ? `https://meet.google.com/${meetingCode}` : '');
      const course = dto.course?.trim() || 'General Consultation';

      let startedAtDate: Date;
      if (dto.started_at) {
        startedAtDate =
          typeof dto.started_at === 'number'
            ? new Date(dto.started_at)
            : new Date(String(dto.started_at));
      } else {
        startedAtDate = new Date();
      }
      if (isNaN(startedAtDate.getTime())) startedAtDate = new Date();

      let endedAtDate: Date;
      if (dto.ended_at) {
        endedAtDate =
          typeof dto.ended_at === 'number'
            ? new Date(dto.ended_at)
            : new Date(String(dto.ended_at));
      } else {
        endedAtDate = new Date();
      }
      if (isNaN(endedAtDate.getTime())) endedAtDate = new Date();

      let durationSecs = dto.duration_seconds;
      if (durationSecs === undefined || durationSecs === null) {
        durationSecs = Math.max(
          0,
          Math.floor((endedAtDate.getTime() - startedAtDate.getTime()) / 1000),
        );
      }

      let durationMins = dto.duration_minutes;
      if (durationMins === undefined || durationMins === null) {
        durationMins = Math.max(0, Math.ceil(durationSecs / 60));
      }
      const meetingDate = dto.meeting_date || manilaDateKey(startedAtDate);
      const startTime = dto.start_time || manilaTimeKey(startedAtDate);
      const endTime = dto.end_time || manilaTimeKey(endedAtDate);
      const info = dto.info || null;

      const transcriptJson = dto.transcript
        ? JSON.stringify(dto.transcript)
        : null;
      const transcriptSource =
        dto.transcript_source ||
        (Array.isArray(dto.transcript)
          ? dto.transcript
              .map((t: any) => `${t.t || ''} - ${t.who || ''}: ${t.text || ''}`)
              .join('\n')
          : null);
      const participantsJson = dto.participants
        ? JSON.stringify(dto.participants)
        : null;
      const wordCount =
        dto.word_count ||
        (transcriptSource
          ? transcriptSource.split(/\s+/).filter(Boolean).length
          : 0);
      const authIn = dto.auth_in === true;
      const authOut = dto.auth_out === true;

      console.log(
        `\n================== [ARIS BACKEND TERMINAL] MEETING SAVED ==================`,
      );
      console.log(`Meeting Code: ${meetingCode}`);
      console.log(`Duration: ${durationMins}m (${durationSecs}s)`);
      console.log(`Auth In: ${authIn} | Auth Out: ${authOut}`);
      console.log(
        `Transcript Lines Received: ${Array.isArray(dto.transcript) ? dto.transcript.length : 0}`,
      );
      if (Array.isArray(dto.transcript) && dto.transcript.length > 0) {
        dto.transcript.forEach((t: any, idx: number) => {
          console.log(
            `  [${idx + 1}] [${t.t || '??'}] ${t.who || 'Unknown'}: ${t.text || ''}`,
          );
        });
      } else {
        console.log(`Transcript: None received in payload`);
      }
      console.log(`Participants: ${JSON.stringify(dto.participants || [])}`);
      console.log(`Word Count: ${wordCount}`);
      console.log(
        `============================================================================\n`,
      );

      let status = (
        dto.status || (dto.transcript ? 'summarized' : 'completed')
      ).toLowerCase();

      // Prevent rapid duplicate inserts for the same meeting code within 30 seconds
      if (meetingCode && meetingCode !== 'unknown') {
        const recentCheck = await client.query(
          `
          SELECT * FROM meeting_records
           WHERE meeting_code = $1
             AND (professor_id = $2 OR ($2 IS NULL AND professor_id IS NULL))
             AND created_at >= NOW() - INTERVAL '30 seconds'
           ORDER BY created_at DESC
           LIMIT 1
          `,
          [meetingCode, professorId],
        );
        if (recentCheck.rows.length > 0) {
          if (
            dto.transcript &&
            (!recentCheck.rows[0].transcript ||
              (Array.isArray(recentCheck.rows[0].transcript) &&
                recentCheck.rows[0].transcript.length === 0))
          ) {
            const updateRes = await client.query(
              `UPDATE meeting_records
                  SET transcript = $1,
                      transcript_source = $2,
                      participants = COALESCE($3, participants),
                      word_count = $4,
                      status = 'summarized',
                      auth_in = auth_in OR $6,
                      auth_out = auth_out OR $7
                WHERE id = $5
            RETURNING *`,
              [
                transcriptJson,
                transcriptSource,
                participantsJson,
                wordCount,
                recentCheck.rows[0].id,
                authIn,
                authOut,
              ],
            );
            return SuccessHandler(
              'Meeting recorded successfully',
              200,
              updateRes.rows[0],
            );
          }
          return SuccessHandler(
            'Meeting recorded successfully',
            200,
            recentCheck.rows[0],
          );
        }
      }

      const insertQuery = `
          INSERT INTO meeting_records (
            professor_id,
            name,
            course,
            meeting_code,
            meeting_url,
            meeting_date,
            start_time,
            end_time,
            started_at,
            ended_at,
            duration_minutes,
            duration_seconds,
            status,
            info,
            transcript,
            transcript_source,
            participants,
            word_count,
            auth_in,
            auth_out
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20
          )
          RETURNING *;
        `;
      const buildParams = (st: string) => [
        professorId,
        name,
        course,
        meetingCode,
        meetingUrl,
        meetingDate,
        startTime,
        endTime,
        startedAtDate,
        endedAtDate,
        durationMins,
        durationSecs,
        st,
        info,
        transcriptJson,
        transcriptSource,
        participantsJson,
        wordCount,
        authIn,
        authOut,
      ];

      let recordRow: Record<string, unknown> | null = null;
      try {
        const res = await client.query(insertQuery, buildParams(status));
        recordRow = res.rows[0];
      } catch (err: unknown) {
        // Fallback in case status enum 'completed' is not accepted by older db enum definition
        const errMsg = err instanceof Error ? err.message : String(err);
        if (errMsg.includes('meeting_status') || errMsg.includes('enum')) {
          status = 'summarized';
          const fallbackRes = await client.query(
            insertQuery,
            buildParams(status),
          );
          recordRow = fallbackRes.rows[0];
        } else {
          throw err;
        }
      }

      // Log the meeting action into meeting_logs
      if (recordRow) {
        try {
          await client.query(
            `
            INSERT INTO meeting_logs (
              action_type,
              action_status,
              professor_id,
              meeting_id,
              user_id,
              metadata
            ) VALUES (
              'create_meeting',
              'success',
              $1,
              $2,
              $3,
              $4
            )
          `,
            [
              professorId,
              recordRow.id,
              user?.id || professorId,
              JSON.stringify({
                meeting_code: meetingCode,
                duration_seconds: durationSecs,
                duration_minutes: durationMins,
                time_in: startedAtDate.toISOString(),
                time_out: endedAtDate.toISOString(),
                auth_in: authIn,
                auth_out: authOut,
                saved_by: user?.email || dto.user_email,
                course,
              }),
            ],
          );
        } catch {
          // Non-blocking log failure
        }
      }

      return SuccessHandler('Meeting recorded successfully', 201, recordRow);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  /** Fingerprint-verified time out. Only the owning professor, and only if auth_in was verified. */
  async setAuthOut(user: UserSession, id: string) {
    try {
      const client = this.databaseService.getClient();
      const professorId = await this.resolveProfessorId(user);
      if (!professorId)
        return ErrorHandler('Professor not found', 403, 'Forbidden');

      const res = await client.query(
        `UPDATE meeting_records
            SET auth_out = true
          WHERE id = $1
            AND professor_id = $2
            AND auth_in = true
        RETURNING *`,
        [id, professorId],
      );
      if (res.rows.length === 0) {
        return ErrorHandler(
          'Meeting not found, not yours, or time in was not verified',
          404,
          'NotFound',
        );
      }
      return SuccessHandler('Time out verified', 200, res.rows[0]);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async fetchMeetings(
    user: UserSession,
    offset = 0,
    limit = 50,
    emailQuery?: string,
  ) {
    try {
      const client = this.databaseService.getClient();
      const professorId = await this.resolveProfessorId(user, emailQuery);

      let query = `
        SELECT mr.*,
               up.firstname,
               up.lastname,
               up.email AS professor_email
          FROM meeting_records mr
          LEFT JOIN user_professors up ON mr.professor_id = up.id
      `;
      const params: unknown[] = [];

      if (professorId) {
        query += ` WHERE (mr.professor_id = $1) `;
        params.push(professorId);
      } else if (emailQuery && emailQuery.trim()) {
        query += ` WHERE LOWER(up.email) = LOWER($1) `;
        params.push(emailQuery.trim());
      } else if (user?.role === 'professor') {
        // If professor account has no match, return empty rather than leaking global meetings
        return SuccessHandler('Meetings retrieved', 200, []);
      }

      query += ` ORDER BY mr.started_at DESC NULLS LAST, mr.created_at DESC LIMIT $${
        params.length + 1
      } OFFSET $${params.length + 2}`;
      params.push(limit, offset);

      const res = await client.query(query, params);
      return SuccessHandler('Meetings retrieved', 200, res.rows);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async fetchSummaries(
    user: UserSession,
    offset = 0,
    limit = 50,
    emailQuery?: string,
  ) {
    try {
      const client = this.databaseService.getClient();
      const professorId = await this.resolveProfessorId(user, emailQuery);

      let query = `
        SELECT mr.*,
               up.firstname,
               up.lastname,
               up.email AS professor_email
          FROM meeting_records mr
          LEFT JOIN user_professors up ON mr.professor_id = up.id
      `;
      const params: unknown[] = [];

      if (professorId) {
        query += ` WHERE (mr.professor_id = $1) `;
        params.push(professorId);
      } else if (emailQuery && emailQuery.trim()) {
        query += ` WHERE LOWER(up.email) = LOWER($1) `;
        params.push(emailQuery.trim());
      } else if (user?.role === 'professor') {
        return SuccessHandler('Summaries retrieved', 200, []);
      }

      query += ` ORDER BY mr.started_at DESC NULLS LAST, mr.created_at DESC LIMIT $${
        params.length + 1
      } OFFSET $${params.length + 2}`;
      params.push(limit, offset);

      const res = await client.query(query, params);

      const summaries = res.rows.map((row) => {
        const profName =
          row.firstname && row.lastname
            ? `${row.firstname} ${row.lastname}`
            : row.professor_email || 'Professor';

        const durationMins =
          row.duration_minutes ||
          (row.duration_seconds ? Math.ceil(row.duration_seconds / 60) : 0);
        let durationFormatted = '0m';
        if (durationMins >= 60) {
          const h = Math.floor(durationMins / 60);
          const m = durationMins % 60;
          durationFormatted = `${h}h ${m.toString().padStart(2, '0')}m`;
        } else {
          durationFormatted = `${durationMins}m`;
        }

        const wordsCount = row.word_count || Math.max(50, durationMins * 110);
        const wordsFormatted = `${wordsCount.toLocaleString()} words`;

        const startStr = row.started_at ? new Date(row.started_at) : null;
        const endStr = row.ended_at ? new Date(row.ended_at) : null;
        const timeDisplay =
          startStr &&
          endStr &&
          !isNaN(startStr.getTime()) &&
          !isNaN(endStr.getTime())
            ? `${fmtManilaTime(startStr)} – ${fmtManilaTime(endStr)}`
            : `${row.start_time || ''} – ${row.end_time || ''}`;

        let dateDisplay = 'Recent';
        if (startStr && !isNaN(startStr.getTime())) {
          dateDisplay = fmtManilaDate(startStr);
        } else if (row.meeting_date) {
          const d = new Date(row.meeting_date);
          dateDisplay = !isNaN(d.getTime())
            ? fmtManilaDate(d)
            : String(row.meeting_date);
        }

        let parsedParticipants = Array.isArray(row.participants)
          ? row.participants
          : null;
        if (!parsedParticipants && typeof row.participants === 'string') {
          try {
            const p = JSON.parse(row.participants);
            if (Array.isArray(p)) parsedParticipants = p;
          } catch {
            // ignore parse error
          }
        }

        const participants =
          parsedParticipants && parsedParticipants.length > 0
            ? parsedParticipants
            : [profName, 'Class Consultation'];

        const overview =
          row.overview?.trim() ||
          (row.info
            ? row.info
            : `Session recorded via Google Meet under code ${row.meeting_code || 'N/A'}. Call duration: ${durationFormatted}. Transcribed and logged for Accomplishment Reporting.`);

        const keyPoints =
          Array.isArray(row.key_points) && row.key_points.length > 0
            ? row.key_points
            : [
                `Google Meet session conducted under code ${row.meeting_code || 'N/A'}.`,
                `Recorded duration: ${durationFormatted} (${wordsFormatted}).`,
                `Course / topic: ${row.course || row.name}.`,
              ];

        const decisions =
          Array.isArray(row.decisions) && row.decisions.length > 0
            ? row.decisions
            : [
                `Consultation session logged in database for Accomplishment Report validation.`,
              ];

        const actions =
          Array.isArray(row.action_items) && row.action_items.length > 0
            ? row.action_items
            : [
                {
                  owner: profName,
                  task: `Review session details for ${row.name || 'meeting'}`,
                  due: dateDisplay,
                },
              ];

        let parsedTranscript:
          { t: string; who: string; text: string }[] | null = null;
        if (Array.isArray(row.transcript)) {
          parsedTranscript = row.transcript;
        } else if (typeof row.transcript === 'string') {
          try {
            const parsed = JSON.parse(row.transcript);
            if (Array.isArray(parsed)) parsedTranscript = parsed;
          } catch {
            // ignore parse error
          }
        }

        const transcript =
          parsedTranscript && parsedTranscript.length > 0
            ? parsedTranscript
            : row.transcript_source
              ? row.transcript_source
                  .split('\n')
                  .filter(Boolean)
                  .map((line: string) => {
                    const match = line.match(
                      /^(\d{1,2}:\d{2}(?:\s*[AP]M)?)\s*-\s*([^:]+):\s*(.*)$/i,
                    );
                    if (match) {
                      return {
                        t: match[1].trim(),
                        who: match[2].trim(),
                        text: match[3].trim(),
                      };
                    }
                    return {
                      t: timeDisplay.split('–')[0]?.trim() || 'Start',
                      who: profName,
                      text: line.trim(),
                    };
                  })
              : [
                  {
                    t: timeDisplay.split('–')[0]?.trim() || 'Start',
                    who: profName,
                    text: `Meeting session started. Code: ${row.meeting_code || 'N/A'}. Duration: ${durationFormatted}.`,
                  },
                  {
                    t: timeDisplay.split('–')[1]?.trim() || 'End',
                    who: 'System',
                    text: `Call completed and logged to PostgreSQL.`,
                  },
                ];

        return {
          id: row.id,
          title: row.name,
          course: row.course || 'General Consultation',
          date: dateDisplay,
          time: timeDisplay,
          duration: durationFormatted,
          participants,
          words: wordsFormatted,
          status: 'Summarized',
          overview,
          keyPoints,
          decisions,
          actions,
          transcript,
          meeting_code: row.meeting_code,
          meeting_url: row.meeting_url,
          created_at: row.created_at,
          auth_in: row.auth_in === true,
          auth_out: row.auth_out === true,
        };
      });

      return SuccessHandler('Meeting summaries retrieved', 200, summaries);
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }

  async deleteMeeting(user: UserSession, id: string) {
    try {
      const client = this.databaseService.getClient();
      await client.query('DELETE FROM meeting_records WHERE id = $1', [id]);
      return SuccessHandler('Meeting deleted', 200, { id });
    } catch (error) {
      return error instanceof Error
        ? ErrorHandler(error.message, 500, error.name)
        : ErrorHandler('Server Error', 500, 'Unknown Error');
    }
  }
}
