# 配線図

Seeed XIAO ESP32-S3 4台と、LoRa の評価ボード E220-900T22S(JP)-EV2 2枚の配線。全体の構成は
[systemConfigurationDiagram.md](../systemConfigurationDiagram.md)、ピンの設定は[firmware/README.md](../firmware/README.md)の「配線」。

ピンは`config.h`の既定値。「D0 / GPIO1」のように、XIAO の基板の印字（D0〜D10）と、`config.h`に書く GPIO 番号を
並べている。2つは番号が違うので、線は印字を見てつなぎ、`config.h`には GPIO 番号を書く。`config.h`で変えたときは、この図も直す。

XIAO ESP32-S3 の印字と GPIO 番号

| 印字 | D0 | D1 | D2 | D3 | D4 | D5 | D6 | D7 | D8 | D9 | D10 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GPIO | 1 | 2 | 3 | 4 | 5 | 6 | 43 | 44 | 7 | 8 | 9 |
| この構成で | E220_TX | E220_RX | 使わない | LINK | M0 | M1 | 使わない | 使わない | AUX | 空き | 空き |

D2（GPIO3）は起動のときに読まれるストラッピングピン、D6/D7（GPIO43/44）は起動のときにログが出る UART0 なので使わない。

| 場所 | 機器 | `NODE_ROLE` | つなぐもの |
| --- | --- | --- | --- |
| バス停 | ESP32 ① | `ROLE_UART_SENDER` | バス停②（UART） |
| バス停 | ESP32 ② | `ROLE_LORA_SENDER` | バス停①（UART）、評価ボード① |
| 食堂 | ESP32 ① | `ROLE_WIFI` | なし（USB の電源だけ） |
| 食堂 | ESP32 ②（ゲートウェイ） | `ROLE_GATEWAY` | 評価ボード② |

## バス停

```mermaid
flowchart LR
  USB1(["USB 電源"])
  USB2(["USB 電源"])

  subgraph B1["ESP32 ① バス停（ROLE_UART_SENDER）"]
    direction TB
    B1_USB["USB"]
    B1_TX["D3 / GPIO4（LINK_TX_PIN）"]
    B1_GND["GND"]
  end

  subgraph B2["ESP32 ② バス停（ROLE_LORA_SENDER）"]
    direction TB
    B2_USB["USB"]
    B2_RX["D3 / GPIO4（LINK_RX_PIN）"]
    B2_5V["5V"]
    B2_GND["GND"]
    B2_ETX["D0 / GPIO1（E220_TX_PIN）"]
    B2_ERX["D1 / GPIO2（E220_RX_PIN）"]
    B2_M0["D4 / GPIO5（E220_M0_PIN）"]
    B2_M1["D5 / GPIO6（E220_M1_PIN）"]
    B2_AUX["D8 / GPIO7（E220_AUX_PIN）"]
  end

  subgraph L1["評価ボード ① E220-900T22S(JP)-EV2"]
    direction TB
    L1_VCC["VCC"]
    L1_GND["GND"]
    L1_RXD["RXD"]
    L1_TXD["TXD"]
    L1_M0["M0"]
    L1_M1["M1"]
    L1_AUX["AUX"]
    L1_VDD["Vdd（つながない）"]
    L1_SMA["SMA"]
  end

  ANT1(["LoRa アンテナ"])

  USB1 --- B1_USB
  USB2 --- B2_USB

  B1_TX -->|"UART 115200bps"| B2_RX
  B1_GND --- B2_GND

  B2_5V ---|"電源"| L1_VCC
  B2_GND --- L1_GND
  B2_ETX -->|"UART 9600bps"| L1_RXD
  L1_TXD -->|"UART 9600bps"| B2_ERX
  B2_M0 --> L1_M0
  B2_M1 --> L1_M1
  L1_AUX -->|"動作中か"| B2_AUX
  L1_SMA --- ANT1
```

## 食堂

```mermaid
flowchart LR
  USB3(["USB 電源"])
  USB4(["USB 電源"])

  subgraph C1["ESP32 ① 食堂（ROLE_WIFI）"]
    direction TB
    C1_USB["USB"]
  end

  subgraph C2["ESP32 ② 食堂（ROLE_GATEWAY）"]
    direction TB
    C2_USB["USB"]
    C2_5V["5V"]
    C2_GND["GND"]
    C2_ETX["D0 / GPIO1（E220_TX_PIN）"]
    C2_ERX["D1 / GPIO2（E220_RX_PIN）"]
    C2_M0["D4 / GPIO5（E220_M0_PIN）"]
    C2_M1["D5 / GPIO6（E220_M1_PIN）"]
    C2_AUX["D8 / GPIO7（E220_AUX_PIN）"]
  end

  subgraph L2["評価ボード ② E220-900T22S(JP)-EV2"]
    direction TB
    L2_VCC["VCC"]
    L2_GND["GND"]
    L2_RXD["RXD"]
    L2_TXD["TXD"]
    L2_M0["M0"]
    L2_M1["M1"]
    L2_AUX["AUX"]
    L2_VDD["Vdd（つながない）"]
    L2_SMA["SMA"]
  end

  ANT2(["LoRa アンテナ"])
  WIFI(["学内 Wi-Fi → クラウド"])

  USB3 --- C1_USB
  USB4 --- C2_USB

  C2_5V ---|"電源"| L2_VCC
  C2_GND --- L2_GND
  C2_ETX -->|"UART 9600bps"| L2_RXD
  L2_TXD -->|"UART 9600bps"| C2_ERX
  C2_M0 --> L2_M0
  C2_M1 --> L2_M1
  L2_AUX -->|"動作中か"| C2_AUX
  L2_SMA --- ANT2

  C1 -.->|"Wi-Fi"| WIFI
  C2 -.->|"Wi-Fi"| WIFI
```

## 結線表

ESP32 と評価ボード（バス停②と評価ボード①、食堂②と評価ボード②。どちらも同じ）

| XIAO ESP32-S3 | 評価ボード | 向き | メモ |
| --- | --- | --- | --- |
| 5V | VCC | ESP32 → ボード | 3.1〜5.5V。送信するときに約43mA |
| GND | GND | | |
| D0 / GPIO1（`E220_TX_PIN`） | RXD | ESP32 → ボード | TX と RX は交差させる |
| D1 / GPIO2（`E220_RX_PIN`） | TXD | ボード → ESP32 | |
| D4 / GPIO5（`E220_M0_PIN`） | M0 | ESP32 → ボード | モードの切り替え。ファームが動かす |
| D5 / GPIO6（`E220_M1_PIN`） | M1 | ESP32 → ボード | |
| D8 / GPIO7（`E220_AUX_PIN`） | AUX | ボード → ESP32 | High なら空いている |
| — | Vdd | | つながない。VCC と Vdd はどちらか一方から電源を取る |
| — | SMA | | アンテナ。金属のケースの外で、上向きに立てる |

バス停①とバス停②

| バス停① | バス停② | メモ |
| --- | --- | --- |
| D3 / GPIO4（`LINK_TX_PIN`） | D3 / GPIO4（`LINK_RX_PIN`） | ①から②への一方向。戻りの線は要らない |
| GND | GND | 必ず共通にする |

## 気をつけること

- 評価ボードの信号は 3.3V の TTL なので、ESP32 と直結でよい。レベル変換は要らない
- 評価ボードの VCC は ESP32 の 5V ピン（USB の 5V）から取る。USB 電源は 5V 1A 以上を使う
- バス停①と②の UART は TTL なので、線は数 m まで。離れるなら RS-485 の変換モジュールを挟む
  （[hardware/README.md](../README.md)の18）
- アンテナをつながずに LoRa を送らない。モジュールを傷めることがある

## 確認すること

- バス停の電源の取り方（コンセント、モバイルバッテリーなど）
