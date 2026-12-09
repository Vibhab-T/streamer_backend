import { Module } from "@nestjs/common";
import { UsersModule } from "../users/users.module.js";
import { AuthController } from "./auth.controller.js";
import { CredentialsService } from "./credentials.service.js";
import { DrizzleRefreshTokenStore } from "./drizzle-refresh-token.store.js";
import { JwtAuth } from "./jwt-auth.provider.js";
import { AccountController } from "./account.controller.js";
import { PasswordResetService } from "./password-reset.service.js";
import { PasswordResetRepository } from "./password-reset.repository.js";
import { ConsoleMailService, MailService } from "./mail.service.js";

@Module({
  imports: [UsersModule],
  controllers: [AuthController, AccountController],
  providers: [
    JwtAuth,
    CredentialsService,
    DrizzleRefreshTokenStore,
    PasswordResetService,
    PasswordResetRepository,
    { provide: MailService, useClass: ConsoleMailService },
  ],
})
export class AuthModule {}
