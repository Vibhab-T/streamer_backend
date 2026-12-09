import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { NodePgDatabase } from "drizzle-orm/node-postgres";
import { passwordResetTokens, users } from "../database/schema.js";
import { and, eq, gt, isNull } from "drizzle-orm";

@Injectable()
export class PasswordResetRepository {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  async create(userId: string, tokenHash: string, expiresAt: Date) {
    await this.db.transaction(async (tx) => {
      //new link valid
      await tx
        .delete(passwordResetTokens)
        .where(eq(passwordResetTokens.userId, userId));
      await tx
        .insert(passwordResetTokens)
        .values({ userId, tokenHash, expiresAt });
    });
  } /** Burns the token and sets the new password atomically. Returns userId or null. */
  consume(tokenHash: string, passwordHash: string): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(passwordResetTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(passwordResetTokens.tokenHash, tokenHash),
            isNull(passwordResetTokens.usedAt),
            gt(passwordResetTokens.expiresAt, new Date()),
          ),
        )
        .returning({ userId: passwordResetTokens.userId });
      if (!row) return null;
      await tx
        .update(users)
        .set({ passwordHash })
        .where(eq(users.id, row.userId));
      return row.userId;
    });
  }
}
