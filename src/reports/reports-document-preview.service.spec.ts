import { ServiceUnavailableException } from '@nestjs/common';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { ReportsDocumentPreviewService } from './reports-document-preview.service';

describe('ReportsDocumentPreviewService', () => {
  const originalLibreOfficePath = process.env.LIBREOFFICE_PATH;

  afterEach(() => {
    if (originalLibreOfficePath === undefined) {
      delete process.env.LIBREOFFICE_PATH;
    } else {
      process.env.LIBREOFFICE_PATH = originalLibreOfficePath;
    }
  });

  it('reports an unavailable converter when LibreOffice is not installed', async () => {
    process.env.LIBREOFFICE_PATH = join(
      tmpdir(),
      `aris-missing-libreoffice-${randomUUID()}`,
    );

    await expect(
      new ReportsDocumentPreviewService().convertDocxToPdf(Buffer.from('docx')),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
