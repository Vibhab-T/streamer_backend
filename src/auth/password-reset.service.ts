import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PasswordHasher } from "@nestjs/authentication";
import { createHash, randomBytes } from "node:crypto";
import type { Env } from "../config.js";
import { UsersRepository } from "../users/users.repository.js";
import { DrizzleRefreshTokenStore } from "./drizzle-refresh-token.store.js";
import { MailService } from "./mail.service.js";
import { PasswordResetRepository } from "./password-reset.repository.js";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

@Injectable()
export class PasswordResetService {
  private readonly logger = new Logger(PasswordResetService.name);

  constructor(
    private readonly users: UsersRepository,
    private readonly resets: PasswordResetRepository,
    private readonly hasher: PasswordHasher,
    private readonly refreshTokens: DrizzleRefreshTokenStore,
    private readonly mail: MailService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // Always resolves the same way, so it doesn't reveal which emails exist.
  async request(email: string): Promise<void> {
    const found = await this.users.findCredentials(email);
    if (!found) return;

    const token = randomBytes(32).toString("base64url");
    await this.resets.create(
      found.user.id,
      sha256(token),
      new Date(Date.now() + 60 * 60 * 1000),
    );

    const url = new URL(
      "/reset-password",
      this.config.get("APP_URL", { infer: true }),
    );
    url.searchParams.set("token", token);

    // not awaited, so response timing doesn't leak whether the account exists
    this.mail
      .sendPasswordReset(found.user.email, url.toString())
      .catch((err) => this.logger.error(`Failed to send reset email: ${err}`));
  }

  async reset(token: string, newPassword: string): Promise<void> {
    const userId = await this.resets.consume(
      sha256(token),
      await this.hasher.hash(newPassword),
    );
    if (!userId) throw new BadRequestException("Invalid or expired token");
    await this.refreshTokens.revokeUserRefreshTokens(userId); // log out everywhere
  }
}
