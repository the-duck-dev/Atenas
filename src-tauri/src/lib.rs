pub mod ai;
pub mod commands;
pub mod config;
pub mod db;
pub mod error;
pub mod fsrs;
pub mod markdown;
pub mod pdf;
pub mod pdf_ocr;
pub mod runner;
pub mod srs;
pub mod vault;
pub mod watcher;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::get_default_vault_path,
            commands::open_vault,
            commands::list_notes,
            commands::list_folders,
            commands::create_folder,
            commands::open_folder_base_note,
            commands::rename_folder,
            commands::delete_folder,
            commands::rename_note,
            commands::create_subnote,
            commands::update_note_tags,
            commands::update_note_icon,
            commands::update_note_cover,
            commands::update_note_parent,
            commands::get_folder_icons,
            commands::set_folder_icon,
            commands::list_tags,
            commands::read_note,
            commands::create_note,
            commands::save_note,
            commands::delete_note,
            commands::move_vault_item,
            commands::create_mirror_note,
            commands::create_mirror_folder,
            commands::set_sync_primary,
            commands::paste_image,
            commands::resolve_aux_asset_path,
            commands::search_vault,
            commands::get_note_links,
            commands::rebuild_index,
            commands::create_aux_code_file,
            commands::read_aux_file,
            commands::write_aux_file,
            commands::run_code_block,
            commands::stop_code_block,
            commands::stop_tab_processes,
            commands::write_pty_input,
            commands::resize_pty,
            commands::set_window_focus,
            commands::get_settings,
            commands::save_settings,
            commands::set_ai_api_key,
            commands::get_ai_key_status,
            commands::delete_ai_api_key,
            commands::create_card_group,
            commands::get_card_group_state,
            commands::add_manual_card,
            commands::update_card,
            commands::delete_card,
            commands::move_card,
            commands::sync_card_group_llm,
            commands::get_due_cards,
            commands::list_all_cards,
            commands::set_card_suspended,
            commands::get_srs_stats,
            commands::submit_card_review,
            commands::get_graph_data,
            commands::list_pdfs,
            commands::open_pdf,
            commands::render_pdf_page,
            commands::crop_pdf_region,
            commands::resolve_pdf_crop_image,
            commands::ocr_pdf_region,
            commands::get_pdf_page_text_spans,
            commands::get_pdf_annotations,
            commands::save_pdf_annotations,
            commands::check_pdf_ocr_env,
            commands::start_pdf_ocr,
            commands::cancel_pdf_ocr,
            commands::get_pdf_ocr_status,
            commands::export_pdf_ocr_note,
            commands::get_tag_graph_config,
            commands::save_tag_graph_config,
            commands::create_tag,
            commands::delete_tag,
            commands::detach_tab_window,
            commands::list_canvases,
            commands::create_canvas,
            commands::read_canvas,
            commands::save_canvas,
            commands::delete_canvas,
            commands::list_ai_agents,
            commands::save_ai_agent,
            commands::delete_ai_agent,
            commands::list_hidden_ai_reviews,
            commands::delete_hidden_ai_review,
            commands::run_ai_note_review,
            commands::run_ai_prompt,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Atenas");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            app_handle.state::<AppState>().registry.shutdown_all();
        }
    });
}
