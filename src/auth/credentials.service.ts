import {
  BadRequestException,
  ConflictException,
  Injectable,
} from "@nestjs/common";
import { UsersRepository } from "../users/users.repository.js";
import { PasswordHasher } from "@nestjs/authentication";
import type { User } from "../users/user.js";
import { DrizzleRefreshTokenStore } from "./drizzle-refresh-token.store.js";

@Injectable()
export class CredentialsService {
  constructor(
    private readonly usersRepository: UsersRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly refreshTokens: DrizzleRefreshTokenStore,
  ) {}

  async register(email: string, password: string): Promise<User> {
    const user = await this.usersRepository.create(
      email,
      await this.passwordHasher.hash(password),
    );
    if (!user) {
      throw new ConflictException("Email already registerd");
    }

    return user;
  }

  async verify(email: string, password: string): Promise<User | null> {
    const found = await this.usersRepository.findCredentials(email);

    const valid = await this.passwordHasher.verify(
      password,
      found?.passwordHash,
    );

    if (!valid || !found) {
      return null;
    }

    if (this.passwordHasher.needsRehash(found.passwordHash)) {
      await this.usersRepository.updatePasswordHash(
        found.user.id,
        await this.passwordHasher.hash(password),
      );
    }

    return found.user;
  }

  async changePassword(
    user: User,
    current: string,
    next: string,
  ): Promise<void> {
    if (!(await this.verify(user.email, current))) {
      throw new BadRequestException("Current password is incorrect");
    }
    await this.usersRepository.updatePasswordHash(
      user.id,
      await this.passwordHasher.hash(next),
    );
    await this.refreshTokens.revokeUserRefreshTokens(user.id);
  }
}
