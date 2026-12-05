import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { notes, type Note } from "../database/schema.js";
import type {
  CreateNoteDto,
  ListNotesQuery,
  UpdateNoteDto,
} from "./notes.schemas.js";

@Injectable()
export class NotesService {
  constructor(@InjectDrizzle() private readonly db: NodePgDatabase) {}

  findAll({ limit, offset }: ListNotesQuery): Promise<Note[]> {
    return this.db
      .select()
      .from(notes)
      .orderBy(desc(notes.createdAt), desc(notes.id))
      .limit(limit)
      .offset(offset);
  }

  async findOne(id: string): Promise<Note> {
    const [note] = await this.db.select().from(notes).where(eq(notes.id, id));
    return note ?? notFound();
  }

  async create(dto: CreateNoteDto): Promise<Note> {
    const [note] = await this.db.insert(notes).values(dto).returning();
    return note;
  }

  async update(id: string, dto: UpdateNoteDto): Promise<Note> {
    const [note] = await this.db
      .update(notes)
      .set({ ...dto, updatedAt: new Date() })
      .where(eq(notes.id, id))
      .returning();
    return note ?? notFound();
  }

  async remove(id: string): Promise<void> {
    const deleted = await this.db
      .delete(notes)
      .where(eq(notes.id, id))
      .returning();
    if (deleted.length === 0) {
      notFound();
    }
  }
}

function notFound(): never {
  throw new NotFoundException("Note not found");
}
