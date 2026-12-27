import { ModalDialog } from '../../ModalDialog.ts'
import { type AnimationClip, type SkinnedMesh } from 'three'
import { type AnimationLoader } from './AnimationLoader.ts'
import { type LoadedAnimationSource } from './interfaces/LoadedAnimationSource'
import CustomAnimationValidation from './CustomAnimationValidation.ts'
import { IncompatibleSkeletonError } from './AnimationImportErrors.ts'
import { ImportedAnimationRetargeter } from './ImportedAnimationRetargeter.ts'
import { type AnimationClipMetadata, type TransformedAnimationClipPair } from './interfaces/TransformedAnimationClipPair.ts'
import { SkeletonType } from '../../enums/SkeletonType.ts'
import { CustomAnimationStorage, type StoredAnimationRecord } from './CustomAnimationStorage.ts'
import { type AnimationImportContext } from './interfaces/AnimationImportContext'

/**
 * Imports custom animations from GLB and FBX files.
 * This is only the import logic: it doesn't touch the DOM. Whatever page owns the import
 * button wires it up (see ImportAnimationsButton) and hands the chosen files to import_files().
 *
 * Animations authored on the Mesh2Motion rig are used as they are. Animations authored on
 * another humanoid rig (Mixamo, etc) are retargeted onto the human skeleton.
 *
 * Imported files are kept in CustomAnimationStorage, and load_stored_animations() brings
 * them back the next time the page opens.
 */
export class CustomAnimationImporter extends EventTarget {
  private readonly animation_loader: AnimationLoader
  private skinned_meshes_to_animate: SkinnedMesh[] = []
  private skeleton_scale: number = 1.0
  private skeleton_type: SkeletonType = SkeletonType.None
  private import_context_provider: (() => AnimationImportContext) | null = null

  constructor (animation_loader: AnimationLoader) {
    super()
    this.animation_loader = animation_loader
  }

  public set_import_context (context: AnimationImportContext): void {
    this.skinned_meshes_to_animate = context.skinned_meshes_to_animate
    this.skeleton_scale = context.skeleton_scale
    this.skeleton_type = context.skeleton_type
  }

  public set_import_context_provider (provider: () => AnimationImportContext): void {
    this.import_context_provider = provider
  }

  /**
   * Imports each file in turn. Results are shown in dialogs, and every successful file
   * dispatches an 'import-success' event with its clips.
   */
  public async import_files (files: File[]): Promise<void> {
    this.sync_import_context_from_provider()

    for (const file of files) {
      const file_name = file.name.toLowerCase()
      if (!file_name.endsWith('.glb') && !file_name.endsWith('.fbx')) {
        new ModalDialog('Unsupported file type. Please select a GLB or FBX file.', 'Error').show()
        continue
      }
      await this.import_animation_file(file)
    }
  }

  /**
   * Loads the animations that were imported earlier for the current rig. The original files are
   * stored, so they go through the same validation and retargeting as a fresh import.
   * Files that can't be read are reported in one dialog, and the rest still load.
   */
  public async load_stored_animations (): Promise<TransformedAnimationClipPair[]> {
    this.sync_import_context_from_provider()

    const records: StoredAnimationRecord[] = await CustomAnimationStorage.get_all_animations(this.skeleton_type)
    const clip_pairs: TransformedAnimationClipPair[] = []
    const failed_files: string[] = []

    for (const record of records) {
      try {
        const file = new File([record.data], record.fileName)
        const { clips } = await this.read_animation_file(file, record.filePath)
        CustomAnimationImporter.apply_stored_name(clips, record.name)
        clip_pairs.push(...clips)
      } catch (error) {
        console.error('Could not load stored animation:', record.fileName, error)
        failed_files.push(record.fileName)
      }
    }

    if (failed_files.length > 0) {
      new ModalDialog('Error', `These saved animations could not be loaded: ${failed_files.join(', ')}`).show()
    }

    return clip_pairs
  }

  /** The name saved for a file with one clip is its display name. It changes when the user renames it */
  private static apply_stored_name (clips: TransformedAnimationClipPair[], stored_name: string): void {
    // files with several clips are stored under all of their names joined together
    if (stored_name.trim() === '' || stored_name === CustomAnimationImporter.joined_clip_names(clips)) {
      return
    }
    clips.forEach((clip_pair, index) => {
      CustomAnimationImporter.set_clip_name(clip_pair, clips.length > 1 ? `${stored_name} ${index + 1}` : stored_name)
    })
  }

  private static joined_clip_names (clips: TransformedAnimationClipPair[]): string {
    return clips.map(clip_pair => clip_pair.display_animation_clip.name).join(', ')
  }

  private static set_clip_name (clip_pair: TransformedAnimationClipPair, name: string): void {
    clip_pair.display_animation_clip.name = name
    clip_pair.original_animation_clip.name = name
  }

  private sync_import_context_from_provider (): void {
    if (this.import_context_provider === null) {
      return
    }

    this.set_import_context(this.import_context_provider())
  }

  private async import_animation_file (file: File): Promise<{ success: boolean, clipCount: number }> {
    try {
      const file_path: string | undefined = (file as File & { path?: string }).path
      const { clips, success_note } = await this.read_animation_file(file, file_path)
      const animation_clip_names_imported = CustomAnimationImporter.joined_clip_names(clips)
      const storage_note: string = await this.store_animation_file(file, animation_clip_names_imported, file_path)

      this.dispatchEvent(new CustomEvent<TransformedAnimationClipPair[]>('import-success', {
        detail: clips
      }))

      const animation_word = clips.length === 1 ? 'animation' : 'animations'
      new ModalDialog(
        'Import Success',
        `${clips.length} ${animation_word} Imported successfully${success_note}: ${animation_clip_names_imported}${storage_note}`
      ).show()

      return { success: true, clipCount: clips.length }
    } catch (error) {
      return CustomAnimationValidation.handle_import_error(error)
    }
  }

  /** @returns a note for the import dialog. Empty when the file was saved */
  private async store_animation_file (file: File, name: string, file_path: string | undefined): Promise<string> {
    try {
      await CustomAnimationStorage.save_animation(
        file.name, name, file.name, await file.arrayBuffer(), this.skeleton_type, file_path ?? file.name)
      return ''
    } catch (error) {
      console.error('Failed to save animation to persistent storage:', error)
      return '<br><br>It could not be saved, so it will be gone the next time you open Mesh2Motion.'
    }
  }

  /**
   * Turns a file into clips for the current skeleton, retargeting them when they come from another rig
   */
  private async read_animation_file (
    file: File,
    file_path: string | undefined
  ): Promise<{ clips: TransformedAnimationClipPair[], success_note: string }> {
    // tell the animation data these are custom animations to help differentiate for custom video previews
    // tags are unused right now, but I want to eventually use them to help filtering
    const metadata_override: Partial<AnimationClipMetadata> = {
      source_type: 'custom-import',
      tags: [],
      custom_storage_id: file.name,
      fileName: file.name,
      filePath: file_path ?? file.name
    }

    const source: LoadedAnimationSource = await this.animation_loader.load_animation_source_file(file)

    let clips: TransformedAnimationClipPair[]
    let success_note: string = ''

    try {
      clips = this.process_mesh2motion_animations(source, metadata_override)
    } catch (error) {
      // not authored on our rig. See if it is a rig we can retarget from
      if (!(error instanceof IncompatibleSkeletonError) || !this.can_retarget()) {
        throw error
      }

      const retargeter = ImportedAnimationRetargeter.create(source.scene, this.skinned_meshes_to_animate[0])
      clips = this.process_retargeted_animations(source, retargeter, file.name, metadata_override)
      success_note = ` (retargeted from a ${retargeter.mapping_type} rig)`
    }

    this.replace_generic_clip_names(clips, file.name)
    return { clips, success_note }
  }

  /** Mixamo names every clip after itself, so the file name says more */
  private replace_generic_clip_names (clips: TransformedAnimationClipPair[], file_name: string): void {
    const base_file_name: string = file_name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ')
    clips.forEach((clip_pair, index) => {
      const clip_name: string = clip_pair.display_animation_clip.name.trim().toLowerCase()
      if (clip_name === '' || clip_name.includes('mixamo')) {
        CustomAnimationImporter.set_clip_name(clip_pair, clips.length > 1 ? `${base_file_name} ${index + 1}` : base_file_name)
      }
    })
  }

  /**
   * Animations authored on the Mesh2Motion rig play as they are
   * @throws {IncompatibleSkeletonError} If the bones don't match our skeleton
   */
  private process_mesh2motion_animations (
    source: LoadedAnimationSource,
    metadata_override: Partial<AnimationClipMetadata>
  ): TransformedAnimationClipPair[] {
    const clip_pairs = this.animation_loader.process_loaded_animations(
      source.animations,
      this.skeleton_scale,
      metadata_override
    )

    // Validate custom animations against our target skeleton
    const clips_to_validate: AnimationClip[] = clip_pairs.map((clip_pair) => clip_pair.display_animation_clip)
    CustomAnimationValidation.validate_animation_bones_match(clips_to_validate, this.skinned_meshes_to_animate)

    return clip_pairs
  }

  /**
   * Animations from other rigs get baked onto our skeleton first
   * @throws {IncompatibleSkeletonError} If the file's rig can't be mapped onto ours
   */
  private process_retargeted_animations (
    source: LoadedAnimationSource,
    retargeter: ImportedAnimationRetargeter,
    file_name: string,
    metadata_override: Partial<AnimationClipMetadata>
  ): TransformedAnimationClipPair[] {
    // Mixamo names every clip "mixamo.com", so a single clip is better off named after its file
    const file_base_name: string = file_name.replace(/\.[^.]+$/, '')
    const retargeted_clips: AnimationClip[] = source.animations.map((clip) =>
      retargeter.retarget(clip, source.animations.length === 1 ? file_base_name : clip.name))

    // baked against the final skeleton, which already has the skeleton scale in it
    return this.animation_loader.process_loaded_animations(retargeted_clips, 1.0, metadata_override)
  }

  /**
   * Retargeting maps onto human chains (arms, legs, spine), so it only works for the human skeleton
   */
  private can_retarget (): boolean {
    return this.skeleton_type === SkeletonType.Human && this.skinned_meshes_to_animate.length > 0
  }
}
