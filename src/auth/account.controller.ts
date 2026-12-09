import { Body, Controller, HttpCode, Post } from "@nestjs/common";
import { CredentialsService } from "./credentials.service.js";
import { minutes, Throttle } from "@nestjs/throttler";
import { CurrentUser } from "@nestjs/authentication";
import type { User } from "../users/user.js";
import {
  type ChangePasswordDto,
  changePasswordSchema,
} from "./auth.schemas.js";

@Controller("auth")
export class AccountController {
  constructor(private readonly credentials: CredentialsService) {}

  @Throttle({ default: { limit: 5, ttl: minutes(15) } })
  @Post("change-password")
  @HttpCode(204)
  async changePassword(
    @CurrentUser() user: User,
    @Body({ schema: changePasswordSchema }) body: ChangePasswordDto,
  ) {
    await this.credentials.changePassword(
      user,
      body.currentPassword,
      body.newPassword,
    );
  }
}
