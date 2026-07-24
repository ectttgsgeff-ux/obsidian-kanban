import update from 'immutability-helper';
import { Menu, Notice, Platform, TFile, TFolder } from 'obsidian';
import { Dispatch, StateUpdater, useCallback } from 'preact/hooks';
import { StateManager } from 'src/StateManager';
import { Path } from 'src/dnd/types';
import { moveEntity } from 'src/dnd/util/data';
import { t } from 'src/lang/helpers';

import { BoardModifiers } from '../../helpers/boardModifiers';
import { applyTemplate, escapeRegExpStr, generateInstanceId } from '../helpers';
import { EditState, Item } from '../types';
import {
  constructDatePicker,
  constructMenuDatePickerOnChange,
  constructMenuTimePickerOnChange,
  constructTimePicker,
} from './helpers';

const KANBAN_FOLDER_ROOT = 'Kanban_folder';

const illegalCharsRegEx = /[\\/:"*?<>|]+/g;
const embedRegEx = /!?\[\[([^\]]*)\.[^\]]+\]\]/g;
const wikilinkRegEx = /!?\[\[([^\]]*)\]\]/g;
const mdLinkRegEx = /!?\[([^\]]*)\]\([^)]*\)/g;
const tagRegEx = /#([^\u2000-\u206F\u2E00-\u2E7F'!"#$%&()*+,.:;<=>?@^`{|}~[\]\\\s\n\r]+)/g;
const condenceWhiteSpaceRE = /\s+/g;

/**
 * Matches only a normal wikilink at the beginning of the card.
 *
 * Accepted:
 * [[File.md]]
 * [[File.md|Visible title]]
 * [[File.md#Heading]]
 *
 * Rejected:
 * Text before [[File.md]]
 * ![[Embedded file.md]]
 * Plain text cards
 */
const leadingWikilinkRegEx = /^\s*\[\[([^\]]+)\]\]/;

interface UseItemMenuParams {
  setEditState: Dispatch<StateUpdater<EditState>>;
  item: Item;
  path: Path;
  boardModifiers: BoardModifiers;
  stateManager: StateManager;
}

/**
 * Resolves the Markdown file opened by the leading wikilink on a card.
 *
 * The file is eligible only when:
 * - the card starts with a normal wikilink;
 * - the link resolves to an existing Markdown TFile;
 * - the resolved file is inside Kanban_folder/;
 * - filename-only links have exactly one matching Markdown file in the vault.
 */
function resolveLinkedCardFile(item: Item, stateManager: StateManager): TFile | null {
  const firstLine = item.data.titleRaw.split(/\r?\n/, 1)[0];
  const linkMatch = firstLine.match(leadingWikilinkRegEx);

  if (!linkMatch) {
    return null;
  }

  /*
   * Remove an optional display alias:
   *
   * [[File.md|Visible title]]
   *             ↓
   * File.md
   */
  const linkTarget = linkMatch[1].split('|', 1)[0].trim();

  /*
   * Remove an optional heading or block subpath:
   *
   * [[File.md#Heading]]
   *            ↓
   * File.md
   */
  const linkPath = linkTarget.split('#', 1)[0].trim();

  if (!linkPath) {
    return null;
  }

  const targetFile = stateManager.app.metadataCache.getFirstLinkpathDest(
    linkPath,
    stateManager.file.path
  );

  if (!(targetFile instanceof TFile)) {
    return null;
  }

  if (targetFile.extension.toLowerCase() !== 'md') {
    return null;
  }

  if (!targetFile.path.startsWith(`${KANBAN_FOLDER_ROOT}/`)) {
    return null;
  }

  /*
   * A filename-only link such as [[Test.md]] may become ambiguous if
   * another Test.md is later created elsewhere in the vault.
   *
   * Require exactly one filename candidate before offering a
   * destructive action.
   *
   * Links containing a path are already explicitly qualified, so this
   * filename uniqueness check is not needed for them.
   */
  if (!linkPath.includes('/')) {
    const targetName = targetFile.name.toLowerCase();

    const sameNameCandidates = stateManager.app.vault
      .getMarkdownFiles()
      .filter((file) => file.name.toLowerCase() === targetName);

    if (sameNameCandidates.length !== 1) {
      return null;
    }
  }

  return targetFile;
}

export function useItemMenu({
  setEditState,
  item,
  path,
  boardModifiers,
  stateManager,
}: UseItemMenuParams) {
  return useCallback(
    (e: MouseEvent) => {
      const coordinates = { x: e.clientX, y: e.clientY };
      const hasDate = !!item.data.metadata.date;
      const hasTime = !!item.data.metadata.time;

      /*
       * Resolve once while constructing the menu.
       *
       * If the card does not have one safe and unambiguous linked file,
       * the "Delete card file" option is not displayed.
       */
      const linkedCardFile = resolveLinkedCardFile(item, stateManager);

      const menu = new Menu().addItem((i) => {
        i.setIcon('lucide-edit')
          .setTitle(t('Edit card'))
          .onClick(() => setEditState(coordinates));
      });

      menu
        .addItem((i) => {
          i.setIcon('lucide-file-plus-2')
            .setTitle(t('New note from card'))
            .onClick(async () => {
              const prevTitle = item.data.titleRaw.split('\n')[0].trim();
              const sanitizedTitle = prevTitle
                .replace(embedRegEx, '$1')
                .replace(wikilinkRegEx, '$1')
                .replace(mdLinkRegEx, '$1')
                .replace(tagRegEx, '$1')
                .replace(illegalCharsRegEx, ' ')
                .trim()
                .replace(condenceWhiteSpaceRE, ' ');

              const newNoteFolder = stateManager.getSetting('new-note-folder');
              const newNoteTemplatePath = stateManager.getSetting('new-note-template');

              const targetFolder = newNoteFolder
                ? (stateManager.app.vault.getAbstractFileByPath(newNoteFolder as string) as TFolder)
                : stateManager.app.fileManager.getNewFileParent(stateManager.file.path);

              const newFile = (await (stateManager.app.fileManager as any).createNewMarkdownFile(
                targetFolder,
                sanitizedTitle
              )) as TFile;

              const newLeaf = stateManager.app.workspace.splitActiveLeaf();

              await newLeaf.openFile(newFile);

              stateManager.app.workspace.setActiveLeaf(newLeaf, false, true);

              await applyTemplate(stateManager, newNoteTemplatePath as string | undefined);

              const newTitleRaw = item.data.titleRaw.replace(
                prevTitle,
                stateManager.app.fileManager.generateMarkdownLink(newFile, stateManager.file.path)
              );

              boardModifiers.updateItem(path, stateManager.updateItemContent(item, newTitleRaw));
            });
        })
        .addItem((i) => {
          i.setIcon('lucide-link')
            .setTitle(t('Copy link to card'))
            .onClick(() => {
              if (item.data.blockId) {
                navigator.clipboard.writeText(
                  `${this.app.fileManager.generateMarkdownLink(
                    stateManager.file,
                    '',
                    '#^' + item.data.blockId
                  )}`
                );
              } else {
                const id = generateInstanceId(6);

                navigator.clipboard.writeText(
                  `${this.app.fileManager.generateMarkdownLink(stateManager.file, '', '#^' + id)}`
                );

                boardModifiers.updateItem(
                  path,
                  stateManager.updateItemContent(
                    update(item, { data: { blockId: { $set: id } } }),
                    item.data.titleRaw
                  )
                );
              }
            });
        })
        .addSeparator();

      if (/\n/.test(item.data.titleRaw)) {
        menu.addItem((i) => {
          i.setIcon('lucide-wrap-text')
            .setTitle(t('Split card'))
            .onClick(async () => {
              const titles = item.data.titleRaw.split(/[\r\n]+/g).map((t) => t.trim());
              const newItems = await Promise.all(
                titles.map((title) => {
                  return stateManager.getNewItem(title, ' ');
                })
              );

              boardModifiers.splitItem(path, newItems);
            });
        });
      }

      menu
        .addItem((i) => {
          i.setIcon('lucide-copy')
            .setTitle(t('Duplicate card'))
            .onClick(() => boardModifiers.duplicateEntity(path));
        })
        .addItem((i) => {
          i.setIcon('lucide-list-start')
            .setTitle(t('Insert card before'))
            .onClick(() =>
              boardModifiers.insertItems(path, [stateManager.getNewItem('', ' ', true)])
            );
        })
        .addItem((i) => {
          i.setIcon('lucide-list-end')
            .setTitle(t('Insert card after'))
            .onClick(() => {
              const newPath = [...path];

              newPath[newPath.length - 1] = newPath[newPath.length - 1] + 1;

              boardModifiers.insertItems(newPath, [stateManager.getNewItem('', ' ', true)]);
            });
        })
        .addItem((i) => {
          i.setIcon('lucide-arrow-up')
            .setTitle(t('Move to top'))
            .onClick(() => boardModifiers.moveItemToTop(path));
        })
        .addItem((i) => {
          i.setIcon('lucide-arrow-down')
            .setTitle(t('Move to bottom'))
            .onClick(() => boardModifiers.moveItemToBottom(path));
        })
        .addItem((i) => {
          i.setIcon('lucide-archive')
            .setTitle(t('Archive card'))
            .onClick(() => boardModifiers.archiveItem(path));
        });

      /*
       * This action is intentionally separate from "Delete card".
       *
       * It deletes only the linked Markdown file. The Kanban card
       * remains on the board as an unresolved link.
       */
      if (linkedCardFile) {
        menu.addItem((i) => {
          i.setIcon('lucide-trash-2')
            .setTitle('Delete card and file')
            .onClick(async () => {
              try {
                /*
                * Resolve the target again before starting the destructive
                * operation. This protects against a rename, move, deletion,
                * or new filename ambiguity while the menu was open.
                */
                const currentFile = resolveLinkedCardFile(item, stateManager);

                if (!currentFile || currentFile.path !== linkedCardFile.path) {
                  new Notice(
                    'Deletion canceled because the linked card file changed or is no longer unambiguous.'
                  );
                  return;
                }

                const fileManager = stateManager.app.fileManager as any;

                /*
                * In the running Obsidian version, promptForDeletion performs
                * the complete native File Explorer deletion workflow:
                * confirmation followed by deletion using the configured
                * trash behavior.
                */
                const deleted = await fileManager.promptForDeletion(currentFile);

                if (!deleted) {
                  return;
                }

                /*
                * The file was successfully deleted through Obsidian.
                * Now remove the corresponding Kanban card using Kanban's
                * existing deletion operation.
                */
                boardModifiers.deleteEntity(path);
              } catch (error) {
                console.warn(
                  '[Kanban shadow test] Could not delete the card and linked file.',
                  error
                );

                new Notice('The card and its linked file could not both be deleted.');
              }
            });
        });
      }

      menu
        .addItem((i) => {
          i.setIcon('lucide-trash-2')
            .setTitle(t('Delete card'))
            .onClick(() => boardModifiers.deleteEntity(path));
        })
        .addSeparator()
        .addItem((i) => {
          i.setIcon('lucide-calendar-check')
            .setTitle(hasDate ? t('Edit date') : t('Add date'))
            .onClick(() => {
              constructDatePicker(
                e.view,
                stateManager,
                coordinates,
                constructMenuDatePickerOnChange({
                  stateManager,
                  boardModifiers,
                  item,
                  hasDate,
                  path,
                }),
                item.data.metadata.date?.toDate()
              );
            });
        });

      if (hasDate) {
        menu.addItem((i) => {
          i.setIcon('lucide-x')
            .setTitle(t('Remove date'))
            .onClick(() => {
              const shouldLinkDates = stateManager.getSetting('link-date-to-daily-note');
              const dateTrigger = stateManager.getSetting('date-trigger');
              const contentMatch = shouldLinkDates
                ? '(?:\\[[^\\]]+\\]\\([^\\)]+\\)|\\[\\[[^\\]]+\\]\\])'
                : '{[^}]+}';
              const dateRegEx = new RegExp(
                `(^|\\s)${escapeRegExpStr(dateTrigger as string)}${contentMatch}`
              );

              const titleRaw = item.data.titleRaw.replace(dateRegEx, '').trim();

              boardModifiers.updateItem(path, stateManager.updateItemContent(item, titleRaw));
            });
        });

        menu.addItem((i) => {
          i.setIcon('lucide-clock')
            .setTitle(hasTime ? t('Edit time') : t('Add time'))
            .onClick(() => {
              constructTimePicker(
                e.view,
                stateManager,
                coordinates,
                constructMenuTimePickerOnChange({
                  stateManager,
                  boardModifiers,
                  item,
                  hasTime,
                  path,
                }),
                item.data.metadata.time
              );
            });
        });

        if (hasTime) {
          menu.addItem((i) => {
            i.setIcon('lucide-x')
              .setTitle(t('Remove time'))
              .onClick(() => {
                const timeTrigger = stateManager.getSetting('time-trigger');
                const timeRegEx = new RegExp(
                  `(^|\\s)${escapeRegExpStr(timeTrigger as string)}{([^}]+)}`
                );

                const titleRaw = item.data.titleRaw.replace(timeRegEx, '').trim();
                boardModifiers.updateItem(path, stateManager.updateItemContent(item, titleRaw));
              });
          });
        }
      }

      menu.addSeparator();

      const addMoveToOptions = (menu: Menu) => {
        const lanes = stateManager.state.children;

        if (lanes.length <= 1) return;

        for (let i = 0, len = lanes.length; i < len; i++) {
          menu.addItem((item) =>
            item
              .setIcon('lucide-square-kanban')
              .setChecked(path[0] === i)
              .setTitle(lanes[i].data.title)
              .onClick(() => {
                if (path[0] === i) return;

                stateManager.setState((boardData) => {
                  return moveEntity(boardData, path, [i, 0]);
                });
              })
          );
        }
      };

      if (Platform.isPhone) {
        addMoveToOptions(menu);
      } else {
        menu.addItem((item) => {
          const submenu = (item as any)
            .setTitle(t('Move to list'))
            .setIcon('lucide-square-kanban')
            .setSubmenu();

          addMoveToOptions(submenu);
        });
      }

      menu.showAtPosition(coordinates);
    },
    [setEditState, item, path, boardModifiers, stateManager]
  );
}