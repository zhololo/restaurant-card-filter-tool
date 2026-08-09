use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};
use unicode_normalization::UnicodeNormalization;

const DATA_DIRECTORY_NAME: &str = "北区餐厅固定名单筛选";
const ROSTER_FILE_NAME: &str = "fixed-roster.json";
const INITIAL_ROSTER_JSON: &str = include_str!("../../data/fixed-roster.json");

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct RosterPerson {
    id: String,
    card_number: String,
    name: String,
    unit: String,
    updated_at: String,
}

fn normalize_card_number(value: &str) -> String {
    value
        .nfkc()
        .filter(|character| !character.is_whitespace())
        .collect::<String>()
        .to_uppercase()
}

fn normalize_text(value: &str) -> String {
    value
        .nfkc()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn validate_and_normalize_roster(json: &str) -> Result<Vec<RosterPerson>, String> {
    let mut roster: Vec<RosterPerson> =
        serde_json::from_str(json).map_err(|error| format!("名单文件不是有效的 JSON：{error}"))?;
    let mut cards = HashSet::new();
    let mut ids = HashSet::new();

    for (index, person) in roster.iter_mut().enumerate() {
        person.card_number = normalize_card_number(&person.card_number);
        person.name = normalize_text(&person.name);
        person.unit = normalize_text(&person.unit);

        if person.card_number.is_empty() || person.name.is_empty() || person.unit.is_empty() {
            return Err(format!(
                "名单第 {} 人存在空卡号、空姓名或空单位。",
                index + 1
            ));
        }

        if !cards.insert(person.card_number.clone()) {
            return Err(format!("名单中存在重复卡号：{}", person.card_number));
        }

        // 历史数据若缺少或重复内部 ID，自动修复；卡号仍是业务上的唯一识别字段。
        let normalized_id = person.id.trim().to_string();
        if normalized_id.is_empty() || !ids.insert(normalized_id.clone()) {
            person.id = format!("person-{}-{}", index + 1, person.card_number);
            ids.insert(person.id.clone());
        } else {
            person.id = normalized_id;
        }
    }

    Ok(roster)
}

fn serialize_roster(roster: &[RosterPerson]) -> Result<String, String> {
    serde_json::to_string_pretty(roster)
        .map(|json| format!("{json}\n"))
        .map_err(|error| format!("名单序列化失败：{error}"))
}

fn roster_path(app: &AppHandle) -> Result<PathBuf, String> {
    let local_data = app
        .path()
        .local_data_dir()
        .map_err(|error| format!("无法定位 Windows 本地数据目录：{error}"))?;
    Ok(local_data
        .join(DATA_DIRECTORY_NAME)
        .join("data")
        .join(ROSTER_FILE_NAME))
}

fn backup_path(path: &Path) -> PathBuf {
    path.with_extension("json.bak")
}

fn temporary_path(path: &Path) -> PathBuf {
    path.with_extension("json.tmp")
}

fn write_roster_file(path: &Path, json: &str) -> Result<String, String> {
    let roster = validate_and_normalize_roster(json)?;
    let normalized_json = serialize_roster(&roster)?;
    let parent = path
        .parent()
        .ok_or_else(|| "固定名单保存路径无效。".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建名单目录：{error}"))?;

    let temp = temporary_path(path);
    let backup = backup_path(path);
    let mut temp_file =
        File::create(&temp).map_err(|error| format!("无法创建临时名单文件：{error}"))?;
    temp_file
        .write_all(normalized_json.as_bytes())
        .and_then(|_| temp_file.sync_all())
        .map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("无法写入临时名单文件：{error}")
        })?;
    drop(temp_file);

    // Windows 不允许 rename 直接覆盖现有文件；先留备份，替换失败时自动恢复。
    if path.exists() {
        fs::copy(path, &backup).map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("无法备份现有名单：{error}")
        })?;
        fs::remove_file(path).map_err(|error| {
            let _ = fs::remove_file(&temp);
            format!("无法替换现有名单：{error}")
        })?;
    }

    if let Err(error) = fs::rename(&temp, path) {
        if backup.exists() {
            let _ = fs::copy(&backup, path);
        }
        let _ = fs::remove_file(&temp);
        return Err(format!("无法完成名单保存，已尝试恢复备份：{error}"));
    }

    Ok(normalized_json)
}

fn read_validated_roster(path: &Path) -> Result<String, String> {
    let json = fs::read_to_string(path).map_err(|error| format!("无法读取名单文件：{error}"))?;
    let roster = validate_and_normalize_roster(&json)?;
    serialize_roster(&roster)
}

#[tauri::command]
fn load_roster(app: AppHandle) -> Result<String, String> {
    let path = roster_path(&app)?;
    if !path.exists() {
        return write_roster_file(&path, INITIAL_ROSTER_JSON);
    }

    match read_validated_roster(&path) {
        Ok(json) => Ok(json),
        Err(primary_error) => {
            let backup = backup_path(&path);
            if !backup.exists() {
                return Err(primary_error);
            }

            // 主文件异常时优先恢复最近一次有效备份，避免一次意外中断导致名单不可用。
            let backup_json = read_validated_roster(&backup).map_err(|backup_error| {
                format!("{primary_error}；备份文件也无法读取：{backup_error}")
            })?;
            fs::copy(&backup, &path)
                .map_err(|error| format!("名单文件损坏且恢复备份失败：{error}"))?;
            Ok(backup_json)
        }
    }
}

#[tauri::command]
fn save_roster(app: AppHandle, json: String) -> Result<(), String> {
    write_roster_file(&roster_path(&app)?, &json).map(|_| ())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![load_roster, save_roster])
        .run(tauri::generate_context!())
        .expect("北区餐厅固定名单筛选启动失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person_json(card_number: &str, name: &str, unit: &str) -> String {
        format!(
            r#"{{"id":"id-{card_number}","cardNumber":"{card_number}","name":"{name}","unit":"{unit}","updatedAt":"2026-08-03T00:00:00.000Z"}}"#
        )
    }

    #[test]
    fn public_initial_roster_is_empty() {
        let roster = validate_and_normalize_roster(INITIAL_ROSTER_JSON).unwrap();
        assert!(roster.is_empty());
    }

    #[test]
    fn card_number_and_text_are_normalized() {
        let json = format!("[{}]", person_json(" ａ 001 ", " 张　三 ", " 第一　单位 "));
        let roster = validate_and_normalize_roster(&json).unwrap();
        assert_eq!(roster[0].card_number, "A001");
        assert_eq!(roster[0].name, "张 三");
        assert_eq!(roster[0].unit, "第一 单位");
    }

    #[test]
    fn duplicate_card_and_empty_unit_are_rejected() {
        let duplicate_json = format!(
            "[{},{}]",
            person_json("CARD001", "张三", "单位甲"),
            person_json(" card001 ", "李四", "单位乙")
        );
        assert!(validate_and_normalize_roster(&duplicate_json)
            .unwrap_err()
            .contains("重复卡号"));

        let empty_unit_json = format!("[{}]", person_json("CARD002", "王五", "　"));
        assert!(validate_and_normalize_roster(&empty_unit_json)
            .unwrap_err()
            .contains("空单位"));
    }
}
