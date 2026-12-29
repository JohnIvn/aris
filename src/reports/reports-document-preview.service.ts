import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

const execFileAsync = promisify(execFile);

@Injectable()
export class ReportsDocumentPreviewService {
  private readonly logger = new Logger(ReportsDocumentPreviewService.name);

  async convertDocxToPdf(docx: Buffer): Promise<Buffer> {
    const workingDirectory = await mkdtemp(join(tmpdir(), 'aris-preview-'));
    const inputPath = join(workingDirectory, 'document.docx');
    const outputPath = join(workingDirectory, 'document.pdf');

    try {
      await writeFile(inputPath, docx);

      try {
        this.logger.log('Starting LibreOffice DOCX-to-PDF conversion.');
        await execFileAsync(
          process.env.LIBREOFFICE_PATH || 'soffice',
          [
            '--headless',
            '--nologo',
            '--nodefault',
            '--nofirststartwizard',
            `-env:UserInstallation=${pathToFileURL(join(workingDirectory, 'profile')).href}`,
            '--convert-to',
            'pdf:writer_pdf_Export',
            '--outdir',
            workingDirectory,
            inputPath,
          ],
          { timeout: 90_000, maxBuffer: 2 * 1024 * 1024 },
        );
        this.logger.log('LibreOffice DOCX-to-PDF conversion finished.');
      } catch (error) {
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? error.code
            : undefined;
        if (code === 'ENOENT') {
          this.logger.error(
            'LibreOffice was not found. Install LibreOffice Writer or set LIBREOFFICE_PATH.',
          );
          throw new ServiceUnavailableException(
            'LibreOffice preview conversion is unavailable.',
          );
        }

        this.logger.error(
          `LibreOffice failed to convert a DOCX file: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        if (code === 'ETIMEDOUT') {
          throw new ServiceUnavailableException(
            'Document preview conversion timed out.',
          );
        }
        throw new UnprocessableEntityException(
          'LibreOffice could not render this DOCX file.',
        );
      }

      let pdf: Buffer;
      try {
        pdf = await readFile(outputPath);
      } catch (error) {
        const code =
          typeof error === 'object' && error !== null && 'code' in error
            ? error.code
            : undefined;
        if (code === 'ENOENT') {
          throw new UnprocessableEntityException(
            'LibreOffice did not produce a PDF for this DOCX file.',
          );
        }
        throw error;
      }

      if (!pdf.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
        throw new UnprocessableEntityException(
          'LibreOffice produced an invalid PDF preview.',
        );
      }
      return pdf;
    } finally {
      await rm(workingDirectory, { recursive: true, force: true });
    }
  }
}
