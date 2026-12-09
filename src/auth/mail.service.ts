import { Injectable, Logger } from "@nestjs/common";

export abstract class MailService {
  abstract sendPasswordReset(to: string, url: string): Promise<void>;
}

@Injectable()
export class ConsoleMailService extends MailService {
  private readonly logger = new Logger("Mail");

  async sendPasswordReset(to: string, url: string): Promise<void> {
    this.logger.log(`Password reset for ${to}: ${url}`);
  }
}
