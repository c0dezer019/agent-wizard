"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { detectStackTags, isRecommended } = require("./detect");
const { mkTempDir } = require("./test-helpers");

function project(files) {
  const root = mkTempDir();
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
}

const KOTLIN = { name: "kotlin-engineer", description: "Android-native Kotlin code" };
const FLUTTER = { name: "flutter-dev", description: "Flutter apps for Android and iOS" };
const RN = { name: "react-native-dev", description: "React Native apps for iOS/Android" };

test("detectStackTags: Android project using a version catalog is tagged kotlin and android", () => {
  const tags = detectStackTags(project({
    "build.gradle.kts": "plugins { alias(libs.plugins.android.application) apply false }",
    "gradle/libs.versions.toml": '[versions]\nkotlin = "2.4.0"\n',
  }));
  assert.ok(tags.has("kotlin"));
  assert.ok(tags.has("android"));
  assert.ok(isRecommended(KOTLIN, tags));
});

test("detectStackTags: plugin ids declared only in app/build.gradle are found", () => {
  const tags = detectStackTags(project({
    "build.gradle": "",
    "app/build.gradle": 'plugins { id "com.android.application"; id "org.jetbrains.kotlin.android" }',
  }));
  assert.ok(tags.has("kotlin"));
  assert.ok(tags.has("android"));
});

test("detectStackTags: Java project with Kotlin DSL build script is not tagged kotlin", () => {
  const tags = detectStackTags(project({ "build.gradle.kts": "plugins { java }" }));
  assert.deepEqual([...tags], ["java"]);
});

test("detectStackTags: Flutter, Swift package and Xcode projects are tagged", () => {
  assert.ok(detectStackTags(project({ "pubspec.yaml": "dependencies:\n  flutter:\n    sdk: flutter\n" })).has("flutter"));
  assert.ok(detectStackTags(project({ "Package.swift": "// swift-tools-version:6.0" })).has("swift"));
  const xcode = detectStackTags(project({ "App.xcodeproj/project.pbxproj": "" }));
  assert.ok(xcode.has("swift"));
  assert.ok(xcode.has("ios"));
});

test("isRecommended: cross-platform agents are not recommended for a native Android project", () => {
  const tags = new Set(["java", "kotlin", "android"]);
  assert.equal(isRecommended(FLUTTER, tags), false);
  assert.equal(isRecommended(RN, tags), false);
});

test("isRecommended: cross-platform agents are recommended when their framework is detected", () => {
  assert.ok(isRecommended(FLUTTER, detectStackTags(project({ "pubspec.yaml": "sdk: flutter" }))));
  const rn = detectStackTags(project({
    "package.json": '{"dependencies":{"react":"19","react-native":"0.8"}}',
  }));
  assert.ok(isRecommended(RN, rn));
});
