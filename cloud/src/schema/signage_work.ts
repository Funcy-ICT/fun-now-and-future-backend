import { z } from "zod";
import { REVIEWED_POST_FIELDS } from "./review";
import { SIGNAGE_TEMPLATE_IDS, SIGNAGE_TEMPLATES, SignageValuesSchema } from "./signage_template";

// サイネージに出すLottieの作品。画像の投稿(prAssets)とは別のコレクションにする(ADR 0021)
export const SignageWorkSchema = z.object({
  ...REVIEWED_POST_FIELDS,
  templateId: z.enum(SIGNAGE_TEMPLATE_IDS),
  title: z.string().min(1, "title is required"),
  values: SignageValuesSchema,
}).superRefine((work, ctx) => {
  const parsed = SIGNAGE_TEMPLATES[work.templateId].safeParse(work.values);
  if (parsed.success) return;
  for (const issue of parsed.error.issues) {
    ctx.addIssue({ code: "custom", message: issue.message, path: ["values", ...issue.path] });
  }
});

export type SignageWork = z.infer<typeof SignageWorkSchema>;
