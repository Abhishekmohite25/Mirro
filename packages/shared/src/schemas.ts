import { z } from 'zod';

export const RoleSchema = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const ShareableRoleSchema = z.enum(['editor', 'commenter', 'viewer']);
export const ObjectTypeSchema = z.enum([
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
]);
export const AnchorSideSchema = z.enum(['top', 'right', 'bottom', 'left', 'auto']);
export const TemplateIdSchema = z.enum(['retrospective', 'user-journey']);

export const CreateObjectSchema = z.object({
  id: z.string().min(1).optional(),
  type: ObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(1).optional(),
  h: z.number().finite().min(1).optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  stroke: z.string().optional(),
  zIndex: z.number().finite().optional(),
  fromId: z.string().nullable().optional(),
  toId: z.string().nullable().optional(),
  fromAnchor: AnchorSideSchema.nullable().optional(),
  toAnchor: AnchorSideSchema.nullable().optional(),
  parentFrameId: z.string().nullable().optional(),
  rotation: z.number().finite().optional(),
  meta: z.string().optional(),
});

export const PatchObjectSchema = z
  .object({
    type: ObjectTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().min(1).optional(),
    h: z.number().finite().min(1).optional(),
    text: z.string().optional(),
    color: z.string().optional(),
    stroke: z.string().optional(),
    zIndex: z.number().finite().optional(),
    fromId: z.string().nullable().optional(),
    toId: z.string().nullable().optional(),
    fromAnchor: AnchorSideSchema.nullable().optional(),
    toAnchor: AnchorSideSchema.nullable().optional(),
    parentFrameId: z.string().nullable().optional(),
    rotation: z.number().finite().optional(),
    meta: z.string().optional(),
  })
  .strict();

export const RegisterSchema = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(100),
  password: z.string().min(6).max(200),
});

export const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const CreateWorkspaceSchema = z.object({
  name: z.string().min(1).max(120),
});

export const CreateBoardSchema = z.object({
  title: z.string().min(1).max(160),
  template: TemplateIdSchema.optional(),
});

export const UpdateBoardSchema = z.object({
  title: z.string().min(1).max(160),
});

export const AddMemberSchema = z.object({
  email: z.string().email(),
  role: RoleSchema,
});

export const UpdateMemberRoleSchema = z.object({
  role: RoleSchema,
});

export const CreateShareLinkSchema = z.object({
  role: ShareableRoleSchema.default('viewer'),
  expiresInHours: z.number().positive().max(24 * 365).optional(),
});

export const CreateCommentSchema = z.object({
  objectId: z.string().min(1),
  parentCommentId: z.string().nullable().optional(),
  body: z.string().min(1).max(4000),
});

export const UpdateCommentSchema = z.object({
  body: z.string().min(1).max(4000).optional(),
  resolved: z.boolean().optional(),
});

export const CreateCheckpointSchema = z.object({
  label: z.string().min(1).max(160).optional(),
});

export const AiClusterRequestSchema = z.object({
  objectIds: z.array(z.string().min(1)).optional(),
});

export const AiDiagramRequestSchema = z.object({
  prompt: z.string().min(3).max(1000),
  direction: z.enum(['LR', 'TB']).optional(),
});

export const VoiceToStickiesSchema = z.object({
  transcript: z.string().max(4000).optional(),
  audioBase64: z.string().optional(),
  mimeType: z.string().optional(),
});
