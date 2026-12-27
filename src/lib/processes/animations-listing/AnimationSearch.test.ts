import { describe, it, expect, beforeEach, vi } from 'vitest'
import { AnimationSearch } from './AnimationSearch'
import { ThemeManager } from '../../ThemeManager'
import { SkeletonType } from '../../enums/SkeletonType'
import { type AnimationEntry } from './interfaces/AnimationEntry'

describe('AnimationSearch - Tabs and Management', () => {
  let search: AnimationSearch

  const visible_names = (): string[] => search.filtered_animations().map(animation => animation.name)

  beforeEach(() => {
    // jsdom doesn't have one. Only used to lazy load preview videos
    vi.stubGlobal('IntersectionObserver', class {
      observe (): void {}
      unobserve (): void {}
      disconnect (): void {}
    })

    document.body.innerHTML = `
      <input type="radio" name="animation-view-mode" value="all" checked />
      <input type="radio" name="animation-view-mode" value="imported" />
      <input type="text" id="animation-filter" />
      <div id="animations-items"></div>
    `

    const library_entry = (name: string): AnimationEntry => ({
      id: `${name}.glb`, name, file: `${name}.glb`, metadata: { source_type: 'default-library', tags: [] }, state: 'unloaded', clip_pair: null
    })

    search = new AnimationSearch('animation-filter', 'animations-items', new ThemeManager(), SkeletonType.Human)
    search.initialize_animations([
      library_entry('Idle_Default'),
      library_entry('Run_Default'),
      {
        id: 'custom-import-1',
        name: 'Mixamo_Dance',
        metadata: { source_type: 'custom-import', tags: [], custom_storage_id: 'dance.glb' },
        state: 'loaded',
        clip_pair: null
      }
    ])
  })

  it('filters by view mode', () => {
    expect(search.get_view_mode()).toBe('all')
    expect(visible_names()).toEqual(['Idle_Default', 'Run_Default', 'Mixamo_Dance'])

    search.set_view_mode('library')
    expect(visible_names()).toEqual(['Idle_Default', 'Run_Default'])

    search.set_view_mode('imported')
    expect(visible_names()).toEqual(['Mixamo_Dance'])

    search.set_view_mode('selected')
    expect(visible_names()).toEqual([])

    const animation = search.get_animation('Idle_Default.glb')
    if (animation === undefined) { throw new Error('animation is missing') }
    animation.isChecked = true
    search.set_view_mode('selected')
    expect(visible_names()).toEqual(['Idle_Default'])
  })

  it('combines the view mode with the text filter', () => {
    const filter = document.querySelector<HTMLInputElement>('#animation-filter')
    if (filter === null) { throw new Error('filter is missing') }
    filter.value = 'default'
    search.set_view_mode('imported')
    expect(visible_names()).toEqual([])
    search.set_view_mode('library')
    expect(visible_names()).toEqual(['Idle_Default', 'Run_Default'])
  })

  it('checks the imported tab after an import', () => {
    search.show_imported_tab()
    expect(search.get_view_mode()).toBe('imported')
    expect(document.querySelector<HTMLInputElement>('input[value="imported"]')?.checked).toBe(true)
  })

  it('renames an animation by id', () => {
    search.rename_animation('custom-import-1', 'HipHop_Groove')
    expect(search.get_animation('custom-import-1')?.name).toBe('HipHop_Groove')
    expect(document.getElementById('animations-items')?.innerHTML).toContain('HipHop Groove')
  })

  it('removes an animation by id', () => {
    search.remove_animation('custom-import-1')
    expect(visible_names()).toEqual(['Idle_Default', 'Run_Default'])
    expect(document.querySelector('.anim-custom-item')).toBeNull()
  })
})
