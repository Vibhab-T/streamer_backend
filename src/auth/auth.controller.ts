import { Public, TokenService } from "@nestjs/authentication";
import {
  Body,
  Controller,
  HttpCode,
  Post,
  UnauthorizedException,
} from "@nestjs/common";
import { CredentialsService } from "./credentials.service.js";
import {
  type ForgotPasswordDto,
  forgotPasswordSchema,
  refreshTokenSchema,
  signInSchema,
  signUpSchema,
  type RefreshTokenDto,
  type SignInDto,
  type SignUpDto,
  resetPasswordSchema,
  type ResetPasswordDto,
} from "./auth.schemas.js";
import { hours, minutes, SkipThrottle, Throttle } from "@nestjs/throttler";
import { ApiSecurity } from "@nestjs/swagger";
import { PasswordResetService } from "./password-reset.service.js";

@Public()
@ApiSecurity({})
@Controller("auth")
export class AuthController {
  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly tokenService: TokenService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @SkipThrottle({ account: true })
  @Throttle({ default: { limit: 10, ttl: hours(1) } })
  @Post("sign-up")
  async signUp(@Body({ schema: signUpSchema }) body: SignUpDto) {
    const user = await this.credentialsService.register(
      body.email,
      body.password,
    );
    return this.tokenService.issue(user.id, {
      method: "password",
      claims: { amr: ["pwd"] },
    });
  }

  @Throttle({
    default: { limit: 30, ttl: minutes(15) },
    account: { limit: 5, ttl: minutes(15) },
  })
  @Post("token")
  @HttpCode(200) //bc default post return code is 201
  async token(@Body({ schema: signInSchema }) body: SignInDto) {
    const user = await this.credentialsService.verify(
      body.email,
      body.password,
    );
    if (!user) {
      throw new UnauthorizedException("Invalid email or password");
    }
    return this.tokenService.issue(user.id, {
      method: "password",
      claims: { amr: ["pwd"] },
    });
  }

  @Post("token/revoke")
  @HttpCode(204)
  async revoke(@Body({ schema: refreshTokenSchema }) body: RefreshTokenDto) {
    await this.tokenService.revoke(body.refreshToken);
  }

  @Throttle({ default: { limit: 10, ttl: hours(1) } })
  @Post("forgot-password")
  @HttpCode(204)
  async forgotPassword(
    @Body({ schema: forgotPasswordSchema }) body: ForgotPasswordDto,
  ) {
    await this.passwordReset.request(body.email);
  }

  @SkipThrottle({ account: true })
  @Throttle({ default: { limit: 10, ttl: minutes(15) } })
  @Post("reset-password")
  @HttpCode(204)
  async resetPassword(
    @Body({ schema: resetPasswordSchema }) body: ResetPasswordDto,
  ) {
    await this.passwordReset.reset(body.token, body.password);
  }
}
