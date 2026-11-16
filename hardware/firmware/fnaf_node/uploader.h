// Wi-Fi への接続と、POST /receiveSensorData への送信。送れなかった分はためて、次の周期に再送する
#pragma once
#include <Arduino.h>
#include <functional>

void uploaderBegin();
// 送る JSON をためる。sendId は JSON に入れておくので、再送でも同じ値になる。コピーしないよう、ムーブで渡す
void uploaderEnqueue(String&& json);
// ためている分を古い順に送る
void uploaderFlush();

// 送信ごとの UUID（v4）
String makeUuid();

// 送る JSON を組み立てる。Arduino の String は、メモリが足りないと連結を黙って飛ばし、途中が欠けた JSON になる
// （サーバーは400を返し、再送もされずに捨てられる）。連結のたびに成否を見て、1つでも失敗したら ok() が false になる
class JsonWriter {
 public:
  // 先に estimate バイトを確保し、devices の配列の手前まで書く。sendId はここで振る
  bool begin(const char* nodeId, const char* location, size_t estimate);
  JsonWriter& add(const char* v) { ok_ = ok_ && s_.concat(v); return *this; }
  JsonWriter& add(const String& v) { ok_ = ok_ && s_.concat(v); return *this; }
  JsonWriter& add(char v) { ok_ = ok_ && s_.concat(v); return *this; }
  JsonWriter& add(int v) { ok_ = ok_ && s_.concat(v); return *this; }
  bool ok() const { return ok_; }
  String&& take() { return std::move(s_); }

 private:
  String s_;
  bool ok_ = true;
};

// build で JSON を組み立ててためる。メモリが足りなければ、ためている古い分から捨てて組み立て直す。
// それでも足りなければ、壊れた JSON は送らずに false を返す
bool uploaderBuildAndEnqueue(const std::function<bool(JsonWriter&)>& build);
