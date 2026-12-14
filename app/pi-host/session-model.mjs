// Ask the live session, not a catalog, what this provider actually enabled.
export function sessionModelState(session) {
  const model = session.model;
  return model ? {
    model: { provider: model.provider, id: model.id },
    thinkingLevel: session.thinkingLevel,
    levels: session.getAvailableThinkingLevels(),
  } : {};
}

export async function applySessionModel(session, model, requestedLevel) {
  if (session.model?.provider !== model.provider || session.model?.id !== model.id) {
    await session.setModel(model);
  }
  // setModel picks the model default; Pi uses a separate setter for effort.
  if (session.getAvailableThinkingLevels().includes(requestedLevel)) {
    session.setThinkingLevel(requestedLevel);
  }
}
