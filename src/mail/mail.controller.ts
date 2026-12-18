// src/mail/mail.controller.ts
import { Controller, Get, NotFoundException, Res } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';

@Controller('mail')
export class MailController {
  @Get('preview')
  getPreview(@Res() res: any) {
    // A page of the email designs with sample data, for working on them. The
    // live server does not serve it to the public: open preview-emails.html
    // from the repository in a browser instead.
    if (process.env.NODE_ENV === 'production') throw new NotFoundException();
    const previewPath = path.join(process.cwd(), 'preview-emails.html');
    if (fs.existsSync(previewPath)) {
      res.setHeader('Content-Type', 'text/html');
      return res.sendFile(previewPath);
    }
    return res.status(404).send('Preview file not found.');
  }
}
