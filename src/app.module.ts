import { Module, StandardSchemaValidationPipe } from "@nestjs/common";
import { APP_GUARD, APP_PIPE } from "@nestjs/core";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { DrizzleModule } from "@nestjs/drizzle";
import { drizzle } from "drizzle-orm/node-postgres";
import { envSchema, type Env } from "./config.js";
import { NotesModule } from "./notes/notes.module.js";
import { AuthenticationModule } from "@nestjs/authentication";
import { AuthModule } from "./auth/auth.module.js";
import { UsersModule } from "./users/users.module.js";
import {
  minutes,
  normalizeIp,
  ThrottlerGuard,
  ThrottlerModule,
} from "@nestjs/throttler";
import { accountEmail } from "./auth/account-email.js";

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        drizzle,
        connection: config.get("DATABASE_URL", { infer: true }),
      }),
    }),
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        accessToken: {
          key: config.get("JWT_SECRET", { infer: true }),
          issuer: "notes-api",
          audience: "notes-api",
          ttl: "15m",
        },
        refreshToken: { ttl: "30d", absoluteTtl: "90d" },
      }),
    }),
    ThrottlerModule.forRoot([
      { name: "default", ttl: minutes(1), limit: 100 }, //per ip on every route.
      {
        name: "account",
        ttl: minutes(5),
        limit: 5,
        skipIf: (context) => !accountEmail(context.switchToHttp().getRequest()),
        getTracker: (req) => `${accountEmail(req)}|${normalizeIp(req.ip)}`,
      },
    ]),
    UsersModule,
    AuthModule,
    NotesModule,
  ],
  providers: [
    { provide: APP_PIPE, useClass: StandardSchemaValidationPipe },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule {}
