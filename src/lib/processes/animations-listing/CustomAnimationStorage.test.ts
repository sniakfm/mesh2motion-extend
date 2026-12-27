import { afterEach, describe, expect, it, vi } from 'vitest'
import { CustomAnimationStorage } from './CustomAnimationStorage'
import { SkeletonType } from '../../enums/SkeletonType'

describe('CustomAnimationStorage on the desktop app', () => {
  const stub_desktop = (written_path: string | null): { manifest: () => string } => {
    let manifest = '{}'
    vi.stubGlobal('__TAURI_INTERNALS__', {
      invoke: async (command: string, args?: Record<string, unknown>): Promise<unknown> => {
        if (command === 'save_to_storage') { return written_path }
        if (command === 'read_storage_manifest') { return manifest }
        if (command === 'save_storage_manifest') { manifest = args?.manifestJson as string }
        if (command === 'list_storage_files') { return ['trot.fbx'] }
        if (command === 'read_from_storage') { return [1, 2, 3] }
        return true
      }
    })
    return { manifest: () => manifest }
  }

  afterEach(() => { vi.unstubAllGlobals() })

  it('only lists an animation for the rig it was imported on', async () => {
    stub_desktop('C:/storage/trot.fbx')
    await CustomAnimationStorage.save_animation('trot.fbx', 'Trot', 'trot.fbx', new ArrayBuffer(3), SkeletonType.Fox)

    const fox_animations = await CustomAnimationStorage.get_all_animations(SkeletonType.Fox)
    expect(fox_animations.map(animation => animation.name)).toEqual(['Trot'])
    expect(await CustomAnimationStorage.get_all_animations(SkeletonType.Human)).toEqual([])
  })

  it('reports a file that could not be written', async () => {
    const desktop = stub_desktop(null)
    await expect(CustomAnimationStorage.save_animation('trot.fbx', 'Trot', 'trot.fbx', new ArrayBuffer(3), SkeletonType.Fox)).rejects.toThrow('trot.fbx')
    expect(desktop.manifest()).toBe('{}')
  })
})
