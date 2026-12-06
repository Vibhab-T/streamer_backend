import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { NodeAdapter, type NestNodeApplication } from "@nestjs/platform-node";
import { AppModule } from "./app.module.js";
import type { Env } from "./config.js";

const app = await NestFactory.create<NestNodeApplication>(
  AppModule,
  new NodeAdapter(),
);
app.useSecurityHeaders();

app.enableShutdownHooks();

const config = app.get<ConfigService<Env, true>>(ConfigService);

app.enableCors({ origin: config.get("CORS_ORIGINS", { infer: true }) });

await app.listen(config.get("PORT", { infer: true }));
