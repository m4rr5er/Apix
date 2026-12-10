// Composer stash — what a session's input box is carrying.
//
// The composer is per-session property, and that includes attachments: the text,
// the image deck and the paste chips all describe ONE half-written message.
// Switching sessions must therefore *replace* the composer with the target
// session's stash — including replacing it with nothing. The bug this module
// exists to prevent: the restore used to run only when a stash existed, so
// switching into a fresh session left the previous session's prompt visibly
// sitting in the box, as if every session shared one composer.

export interface ComposerStash<TImage, TPaste> {
	text: string;
	images: TImage[];
	pastes: TPaste[];
}

/// Build a stash, or null when there is nothing worth keeping (a sent message
/// or an untouched box must not leave an entry behind in the session map).
export function makeComposerStash<TImage, TPaste>(text: string, images: TImage[], pastes: TPaste[]): ComposerStash<TImage, TPaste> | null {
	if (text.length === 0 && images.length === 0 && pastes.length === 0) return null;
	return { text, images, pastes };
}

/// What the composer must contain on entering a session. A missing stash means
/// EMPTY — never "keep whatever was there".
export function composerFor<TImage, TPaste>(stash: ComposerStash<TImage, TPaste> | null | undefined): ComposerStash<TImage, TPaste> {
	if (!stash) return { text: "", images: [], pastes: [] };
	// copy the arrays: the stash outlives the composer state that replaces it, so
	// neither side may ever alias the other's array
	return { text: stash.text, images: [...stash.images], pastes: [...stash.pastes] };
}
