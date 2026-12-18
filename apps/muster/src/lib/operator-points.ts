import { z } from "zod";

export const OperatorPointSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  kind: z.enum(["sortation", "consolidation"]),
  operationalState: z.string().min(1).max(40),
  marketIds: z.array(z.string().min(1).max(200)),
}).strict();

export type OperatorPoint = z.infer<typeof OperatorPointSchema>;

export const OperatorPointsResponseSchema = z.object({
  points: z.array(OperatorPointSchema),
}).strict();
