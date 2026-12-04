export function mergeRoomPresence(liveMembers, recordedMembers) {
  const merged = new Map(liveMembers.map(member => [
    member.userId,
    // A Stream connection may belong to a background app or another room.
    { ...member, isOnline: member.isOnline === false ? false : undefined },
  ]));
  // Stream tracks the chat connection, while the heartbeat tracks this room.
  for (const member of recordedMembers) merged.set(member.userId, member);
  return [...merged.values()];
}
