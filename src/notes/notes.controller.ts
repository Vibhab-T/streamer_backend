import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import {
  createNoteSchema,
  listNotesQuerySchema,
  updateNoteSchema,
  type CreateNoteDto,
  type ListNotesQuery,
  type UpdateNoteDto,
} from "./notes.schemas.js";
import { NotesService } from "./notes.service.js";

const noteId = { schema: z.uuid() };

@Controller("notes")
export class NotesController {
  constructor(private readonly notesService: NotesService) {}

  @Get()
  findAll(@Query({ schema: listNotesQuerySchema }) query: ListNotesQuery) {
    return this.notesService.findAll(query);
  }

  @Get(":id")
  findOne(@Param("id", noteId) id: string) {
    return this.notesService.findOne(id);
  }

  @Post()
  create(@Body({ schema: createNoteSchema }) dto: CreateNoteDto) {
    return this.notesService.create(dto);
  }

  @Patch(":id")
  update(
    @Param("id", noteId) id: string,
    @Body({ schema: updateNoteSchema }) dto: UpdateNoteDto,
  ) {
    return this.notesService.update(id, dto);
  }

  @Delete(":id")
  @HttpCode(204)
  remove(@Param("id", noteId) id: string) {
    return this.notesService.remove(id);
  }
}
