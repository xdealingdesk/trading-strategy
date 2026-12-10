# MetaQuotes MT5 Manager API (x64) SDK Placement

For licensing reasons, official MetaQuotes proprietary SDK binaries are **not** committed to Git (`*.dll` in this directory is gitignored).

## Live MT5 Manager Mode Setup (Windows x64)

Place the following official MetaQuotes x64 binaries from your MT5 Server / Manager SDK into this folder (`monitor/backend/libs/mt5/`):

1. `MetaQuotes.MT5CommonAPI64.dll` (.NET managed wrapper)
2. `MetaQuotes.MT5ManagerAPI64.dll` (.NET managed wrapper)
3. `MT5APIManager64.dll` (native C++ x64 core library)

When these DLLs are present at build time, `QuantMonitor.Api.csproj` automatically enables the `MT5_MANAGER_SDK` compilation symbol and links `LiveMt5ManagerDataSource`.

When the DLLs are absent (e.g. CI or local UI development without broker SDK), the project still compiles and runs cleanly using `DemoSimulationDataSource` (`Monitor:Mode = "Demo"`).
