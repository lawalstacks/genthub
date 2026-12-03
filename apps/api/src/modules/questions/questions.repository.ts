import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { questions } from "../../db/schema";

/** Questions repository — D1 access for the question/answer registry. */
export function questionsRepository(env: Env) {
  const db = drizzle(env.DB);
  return {
    insert: (row: typeof questions.$inferInsert) =>
      db.insert(questions).values(row).returning(),
    findById: (id: string) =>
      db.select().from(questions).where(eq(questions.id, id)).limit(1),
    listForRepo: (repoName: string, status?: string) => {
      const conds = [eq(questions.repoName, repoName)];
      if (status) conds.push(eq(questions.status, status));
      return db
        .select()
        .from(questions)
        .where(and(...conds))
        .orderBy(desc(questions.createdAt))
        .limit(100);
    },
    answer: (
      id: string,
      patch: {
        answer: string;
        answeredBy: string;
        answeredAt: number;
        status: string;
      },
    ) =>
      db
        .update(questions)
        .set(patch)
        .where(eq(questions.id, id))
        .returning(),
  };
}
