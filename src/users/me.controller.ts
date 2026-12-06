import { CurrentUser } from "@nestjs/authentication";
import { Controller, Get } from "@nestjs/common";
import type { User } from "./user.js";

@Controller("me")
export class MeController {
  @Get()
  me(@CurrentUser() user: User) {
    return user;
  }
}
