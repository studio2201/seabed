// SPDX-License-Identifier: GPL-3.0-or-later
// Compositor desktop canvas manager attached to Main.layoutManager._backgroundGroup.
import Gio from 'gi://Gio';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import { build_drop_preview_inline_style, compute_cell_dimensions } from '../../core/ui/tile_style.js';
import { move_uri_to_target, move_uris_to_target, read_external_dnd_uris } from './context_menu.js';
import { compute_dropped_file_slots, snap_pixel_to_slot, sort_desktop_entries } from '../../core/desktop/desktop_grid.js';
import { resolve_desktop_dir_path } from './file_scanner.js';
import { find_open_file_manager_target_at } from './icon_tile.js';

export function _clear_drop_previews(tiler, ) {
    for (const c of tiler.canvases) { c.preview.hide(); for (const tile of c.tiles.values()) tile.set_drop_hover(false); }
}

export function _show_slot_preview(tiler, canvas, tx, ty) {
    tiler._clear_drop_previews();
    const dims = compute_cell_dimensions(tiler.settings.icon_size());
    const snapped = snap_pixel_to_slot(tx - dims.width / 2,
        ty - dims.height / 2, canvas.local_wa, dims.width, dims.height, tiler.settings.start_corner(), dims.gap);
    canvas.preview.set_style(build_drop_preview_inline_style({
        width: dims.width,
            icon_px: dims.icon_px,
            border_width: tiler.settings.border_width(),
            border_radius: tiler.settings.border_radius(), border_color: tiler.settings.border_color_rgba(),
    }));
    canvas.preview.set_position(snapped.x, snapped.y); canvas.preview.show();
    return snapped;
}

export function _setup_drag_monitor(tiler, ) {
    if (!DND || typeof DND.addDragMonitor !== 'function') return;
    tiler.drag_monitor = {
        dragMotion: (ev) => {
            tiler._clear_drop_previews(); tiler.ext_hover_target = null;
            if (!ev?.source?.entry || ev.source.entry.is_special) return DND.DragMotionResult.CONTINUE;
            return find_open_file_manager_target_at(ev.x,
                ev.y, tiler.fm_cache) ? DND.DragMotionResult.MOVE_DROP : DND.DragMotionResult.CONTINUE;
        },
        dragDrop: (ev) => {
            tiler._clear_drop_previews();
            const actor = ev?.dropActor, tile = tiler.dragged_tile, entry = tiler.dragged_entry;
            if (!entry || entry.is_special || !ev?.clutterEvent) return DND.DragDropResult.CONTINUE;
            const [dx, dy] = ev.clutterEvent.get_coords(), fm_uri = find_open_file_manager_target_at(dx, dy, tiler.fm_cache);
            if (!fm_uri) return DND.DragDropResult.CONTINUE;
            tiler.dragged_entry = tiler.dragged_tile = null;
            if (!move_uri_to_target(entry.uri,
                fm_uri, () => tiler.scanner?.schedule_rescan(60))) return DND.DragDropResult.CONTINUE;
            tile?.finish_external_drop(ev.clutterEvent.get_time?.() ?? 0);
            if (actor && actor.get_parent?.() === Main.uiGroup) actor.destroy();
            return DND.DragDropResult.SUCCESS;
        },
    };
    DND.addDragMonitor(tiler.drag_monitor);
}

export function _prefetch_ext_dnd(tiler, ) {
    if (tiler.ext_dnd_uris || tiler.ext_dnd_reading) return;
    tiler.ext_dnd_reading = true;
    read_external_dnd_uris(tiler.ext_dnd_source,
        (uris) => { tiler.ext_dnd_reading = false; if (uris.length > 0) tiler.ext_dnd_uris = uris; });
}

export function _complete_external_drop(tiler, ) {
    const target = tiler.ext_hover_target, src = tiler.ext_dnd_source, cached = tiler.ext_dnd_uris;
    tiler.ext_hover_target = tiler.ext_dnd_uris = tiler.ext_dnd_reading = null; tiler._clear_drop_previews();
    if (!target) return;
    const apply_uris = (uris) => {
        if (!Array.isArray(uris) || uris.length === 0) return;
        if (target.kind === 'tile') { move_uris_to_target(uris, target.uri, () => tiler.scanner?.schedule_rescan(60)); return; }
        const desk_dir = Gio.File.new_for_path(resolve_desktop_dir_path()),
            moved = move_uris_to_target(uris, desk_dir.get_uri(), () => tiler.scanner?.schedule_rescan(60));
        if (moved.length === 0) return;
        const dims = compute_cell_dimensions(tiler.settings.icon_size()), map = tiler.settings.icon_positions();
        const sorted = sort_desktop_entries(tiler.entries,
            tiler.settings.arrange_order(), tiler.settings.sort_special_folders());
        const slots = compute_dropped_file_slots({
            count: moved.length,
            start_col: target.col,
            start_row: target.row,
            custom_slots: map,
            entries: sorted,
        }, {
            workarea: target.local_wa,
            cell_width: dims.width,
            cell_height: dims.height,
            start_corner: tiler.settings.start_corner(),
            gap: dims.gap,
        });
        for (let i = 0; i < moved.length; i += 1) {
            const base = Gio.File.new_for_uri(moved[i]).get_basename(), s = slots[i];
            if (base && s) map[`file:${desk_dir.get_child(base).get_uri()}`] = { col: s.col, row: s.row };
        }
        tiler.settings.set_icon_positions(map);
    };
    if (cached && cached.length > 0) apply_uris(cached);
    else read_external_dnd_uris(src, apply_uris);
}

