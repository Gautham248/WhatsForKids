// The body of a reason-line write (M2-T06b): a tag, the interest for an "interest" line only, and the text.
import { z } from 'zod';

export const LINE_BODY = z.strictObject({
  tag: z.enum(['gift', 'age_fit', 'budget', 'skill', 'interest']),
  interest: z.string().min(1).max(60).nullable(),
  text: z.string().trim().min(1).max(200)
});
