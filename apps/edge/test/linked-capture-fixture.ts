export async function seedLinkedCapture(client, input: {
  id: string;
  subjectKind: "cart" | "load" | "custody-challenge";
  subjectId: string;
  pointId: string;
  userId: string;
  organizationId: string;
  participantId: string;
  ref: string;
  capturedAt: number;
}) {
  await client`
    INSERT INTO linked_capture_sessions (
      id, token_digest, organization_id, point_id, subject_kind, subject_id,
      created_by_user_id, created_by_participant_id, status, capture_ref,
      captured_by_participant_id, captured_at, expires_at, created_at
    ) VALUES (
      ${input.id}, 'integration-fixture', ${input.organizationId}, ${input.pointId}, ${input.subjectKind}, ${input.subjectId},
      ${input.userId}, ${input.participantId}, 'captured', ${input.ref}, ${input.participantId},
      ${new Date(input.capturedAt).toISOString()}, ${new Date(input.capturedAt + 900000).toISOString()}, ${new Date(input.capturedAt).toISOString()}
    )
    ON CONFLICT (capture_ref) DO NOTHING
  `;
}

export async function cleanupLinkedCaptures(client, prefix: string) {
  await client`DELETE FROM linked_capture_sessions WHERE id LIKE ${`${prefix}%`} OR capture_ref LIKE ${`%${prefix}%`} OR organization_id LIKE ${`${prefix}%`}`;
}
