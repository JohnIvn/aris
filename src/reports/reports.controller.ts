import {
  Body,
  BadRequestException,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ReportsService } from './reports.service';
import {
  ReportDeleteDto,
  ReportFetchDto,
  ReportFetchUserDto,
  ReportRecordDto,
  ReportUpdateDto,
  ReportEntryDeleteDto,
  ReportEntryFetchDto,
  ReportEntryFetchReportDto,
  ReportEntryRecordDto,
  ReportEntryUpdateDto,
} from './dto/reports.dto';
import { CurrentUser } from '../lib/decorators/cookie-decorator';
import { type UserSession } from '../lib/data/interfaces';
import { JwtCookieGuard } from '../lib/guards/jwt.guard';
import { Roles } from '../lib/decorators/roles.decorator';
import { BucketFormat, ReportsBucketService } from './reports-bucket.service';
import { ReportsDocumentPreviewService } from './reports-document-preview.service';
import {
  ReportReviewService,
  type AiReviewRequest,
} from '../groq/report-review.service';
import { type FastifyReply, type FastifyRequest } from 'fastify';

// :format is validated against BucketFormat ('ar' | 'dtr'); anything else is a 400
const FormatParam = Param('format', new ParseEnumPipe(BucketFormat));
const MAX_DOCX_PREVIEW_BYTES = 20 * 1024 * 1024;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly reportsBucketService: ReportsBucketService,
    private readonly reportsDocumentPreviewService: ReportsDocumentPreviewService,
    private readonly reportReviewService: ReportReviewService,
  ) {}

  @Get('mobile')
  @Roles('professor', 'staff')
  @UseGuards(JwtCookieGuard)
  async fetchReportsForMobile(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @CurrentUser() user: UserSession,
  ) {
    return this.reportsService.fetchReportsForMobile(user, offset, limit);
  }

  @Patch('mobile/payroll')
  @Roles('professor', 'staff')
  @UseGuards(JwtCookieGuard)
  async setPayrollReceived(
    @Query('report_id') report_id: string,
    @CurrentUser() user: UserSession,
  ) {
    return this.reportsService.setPayrollReceived(report_id, user);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReports(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.reportsService.fetchReports(offset, limit);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReportByUser(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: ReportFetchUserDto,
  ) {
    return this.reportsService.fetchReportByUser(offset, limit, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReportById(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: ReportFetchDto,
  ) {
    return this.reportsService.fetchReportById(offset, limit, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async recordReport(
    @CurrentUser() user: UserSession,
    @Body() data: ReportRecordDto,
  ) {
    return this.reportsService.recordReport(user, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async updateReport(
    @CurrentUser() user: UserSession,
    @Body() data: ReportUpdateDto,
  ) {
    return this.reportsService.updateReport(user, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async deleteReport(
    @CurrentUser() user: UserSession,
    @Body() data: ReportDeleteDto,
  ) {
    return this.reportsService.deleteReport(user, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReportEntries(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
  ) {
    return this.reportsService.fetchReportEntries(offset, limit);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReportEntriesByReport(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: ReportEntryFetchReportDto,
  ) {
    return this.reportsService.fetchReportEntriesByReport(offset, limit, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async fetchReportEntryById(
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
    @Query('limit', new DefaultValuePipe(20), ParseIntPipe) limit: number,
    @Body() data: ReportEntryFetchDto,
  ) {
    return this.reportsService.fetchReportEntryById(offset, limit, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async recordReportEntry(
    @CurrentUser() user: UserSession,
    @Body() data: ReportEntryRecordDto,
  ) {
    return this.reportsService.recordReportEntry(user, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async updateReportEntry(
    @CurrentUser() user: UserSession,
    @Body() data: ReportEntryUpdateDto,
  ) {
    return this.reportsService.updateReportEntry(user, data);
  }

  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async deleteReportEntry(
    @CurrentUser() user: UserSession,
    @Body() data: ReportEntryDeleteDto,
  ) {
    return this.reportsService.deleteReportEntry(user, data);
  }

  /* ── Format files (ar_format / dtr_format buckets) ──
   * One set of routes for every format: /reports/formats/ar/... and
   * /reports/formats/dtr/...
   */

  @Get('formats/:format')
  @UseGuards(JwtCookieGuard)
  async fetchFormats(@FormatParam format: BucketFormat) {
    return this.reportsBucketService.listFiles(format);
  }

  @Get('formats/:format/main')
  getMainFile(@FormatParam format: BucketFormat) {
    return this.reportsBucketService.getMainFile(format);
  }

  @Get('formats/:format/download')
  downloadFile(@FormatParam format: BucketFormat, @Query('name') name: string) {
    return this.reportsBucketService.getFile(format, name);
  }

  @Get('formats/:format/preview')
  @Roles('admin')
  @UseGuards(JwtCookieGuard)
  async previewFile(
    @FormatParam format: BucketFormat,
    @Query('name') name: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const docx = await this.reportsBucketService.getFileBytes(format, name);
    const pdf = await this.reportsDocumentPreviewService.convertDocxToPdf(docx);

    return this.sendPdfPreview(reply, pdf);
  }

  @Post('formats/:format/preview')
  @Roles('admin', 'staff', 'professor')
  @UseGuards(JwtCookieGuard)
  async previewGeneratedFile(
    @FormatParam _format: BucketFormat,
    @Body() data: { content?: string },
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const content = data?.content;
    const maxBase64Length = Math.ceil(MAX_DOCX_PREVIEW_BYTES / 3) * 4;
    if (
      typeof content !== 'string' ||
      content.length === 0 ||
      content.length > maxBase64Length ||
      !BASE64_PATTERN.test(content)
    ) {
      throw new BadRequestException('A valid base64 DOCX file is required.');
    }

    const docx = Buffer.from(content, 'base64');
    if (
      docx.length === 0 ||
      docx.length > MAX_DOCX_PREVIEW_BYTES ||
      docx.toString('base64') !== content
    ) {
      throw new BadRequestException('A valid base64 DOCX file is required.');
    }

    const pdf = await this.reportsDocumentPreviewService.convertDocxToPdf(docx);
    return this.sendPdfPreview(reply, pdf);
  }

  private sendPdfPreview(reply: FastifyReply, pdf: Buffer): Buffer {
    reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', 'inline; filename="document-preview.pdf"')
      .header('Cache-Control', 'private, no-store');
    return pdf;
  }

  @Post('formats/:format/files')
  @Roles('admin', 'professor', 'staff')
  @UseGuards(JwtCookieGuard)
  async uploadFile(
    @CurrentUser() user: UserSession,
    @FormatParam format: BucketFormat,
    @Req() request: FastifyRequest,
    @Query('main') main?: string,
  ) {
    const file = await request.file();
    if (!file)
      return this.reportsBucketService.invalid(
        'A Word (.docx) file is required',
      );
    return this.reportsBucketService.uploadFile(
      user,
      format,
      file,
      main === 'true',
    );
  }

  @Delete('formats/:format/files')
  @Roles('admin', 'professor', 'staff')
  @UseGuards(JwtCookieGuard)
  async deleteFile(
    @FormatParam format: BucketFormat,
    @Query('name') name: string,
  ) {
    return this.reportsBucketService.deleteFile(format, name);
  }

  @Post('formats/:format/main')
  @Roles('admin', 'professor', 'staff')
  @UseGuards(JwtCookieGuard)
  setMainFile(
    @CurrentUser() user: UserSession,
    @FormatParam format: BucketFormat,
    @Body() data: { name?: string },
  ) {
    return this.reportsBucketService.setMainFile(user, format, data.name);
  }

  @Post('ai-review')
  @Roles('admin', 'professor', 'staff')
  @UseGuards(JwtCookieGuard)
  async reviewReport(@Body() body: AiReviewRequest) {
    return this.reportReviewService.reviewAccomplishmentReport(body);
  }
}
