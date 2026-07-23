import { App, Notice, TFolder, normalizePath } from 'obsidian';

const ROOT_FOLDER = 'Kanban_folder';
const INVALID_PATH_CHARACTERS = /[\\/:*?"<>|\u0000-\u001F]/g;

function sanitizePathSegment(value: string): string {
    const firstNonEmptyLine =
        value
            .split(/\r?\n/)
            .find((line) => line.trim().length > 0)
            ?.trim() ?? '';

    return firstNonEmptyLine
        .replace(INVALID_PATH_CHARACTERS, '-')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim();
}

function reportFailure(message: string, error?: unknown): void {
    console.warn(`[Kanban shadow test] ${message}`, error);
    new Notice(message);
}

async function ensureFolder(
    app: App,
    folderPath: string
): Promise<boolean> {
    const existing = app.vault.getAbstractFileByPath(folderPath);

    if (existing instanceof TFolder) {
        return true;
    }

    if (existing) {
        reportFailure(
            `Shadow note skipped: "${folderPath}" exists but is not a folder.`
        );
        return false;
    }

    try {
        await app.vault.createFolder(folderPath);
        return true;
    } catch (error) {
        const createdDuringAttempt =
            app.vault.getAbstractFileByPath(folderPath);

        if (createdDuringAttempt instanceof TFolder) {
            return true;
        }

        reportFailure(
            `Shadow note skipped: could not create folder "${folderPath}".`,
            error
        );
        return false;
    }
}

export async function createShadowNote(
    app: App,
    columnTitle: string,
    cardTitle: string
): Promise<void> {
    try {
        const columnName = sanitizePathSegment(columnTitle);
        const noteName = sanitizePathSegment(cardTitle);

        if (!columnName) {
            reportFailure(
                'Shadow note skipped: the column name cannot produce a valid folder name.'
            );
            return;
        }

        if (!noteName) {
            reportFailure(
                'Shadow note skipped: the card title cannot produce a valid filename.'
            );
            return;
        }

        const rootPath = normalizePath(ROOT_FOLDER);
        const columnPath = normalizePath(
            `${rootPath}/${columnName}`
        );
        const notePath = normalizePath(
            `${columnPath}/${noteName}.md`
        );

        if (!(await ensureFolder(app, rootPath))) {
            return;
        }

        if (!(await ensureFolder(app, columnPath))) {
            return;
        }

        if (app.vault.getAbstractFileByPath(notePath)) {
            reportFailure(
                `Shadow note skipped: "${notePath}" already exists.`
            );
            return;
        }

        await app.vault.create(notePath, '');
    } catch (error) {
        reportFailure(
            'The card was created, but its shadow note could not be created.',
            error
        );
    }
}