import CoreBluetooth
import Foundation

/// Bluetooth heart rate straps, watches that share heart rate, and cadence sensors.
final class Sensors: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    /// Called when the list or a connection changes.
    var changed: ([String: Any]) -> Void = { _ in }

    private static let heart = CBUUID(string: "180D"), heartValue = CBUUID(string: "2A37")
    private static let cycling = CBUUID(string: "1816"), cyclingValue = CBUUID(string: "2A5B")

    private struct Found {
        let device: CBPeripheral
        var name: String
        var kind: String
    }

    private var central: CBCentralManager?
    private var found: [UUID: Found] = [:]
    private var scanning = false
    private var awake = true
    private var heartRate: (value: Int, at: Date)?
    private var cadence: (value: Int, at: Date)?
    private var lastCrank: (turns: UInt16, time: UInt16)?
    private var lastSent = Date.distantPast

    /// Remembered sensors: id, then name and kind.
    private var saved: [String: [String]] {
        get { UserDefaults.standard.dictionary(forKey: "sensors") as? [String: [String]] ?? [:] }
        set { UserDefaults.standard.set(newValue, forKey: "sensors") }
    }

    override init() {
        super.init()
        // Asking for Bluetooth shows a question, so wait until there is a sensor to use.
        if !saved.isEmpty { begin() }
    }

    /// Beats a minute, or nil without a recent reading.
    var heartNow: Int? { heartRate.flatMap { Date().timeIntervalSince($0.at) < 6 ? $0.value : nil } }

    /// Pedal turns a minute. Zero while you coast, nil without a sensor.
    var cadenceNow: Int? {
        guard let cadence, connected(kind: "cadence") else { return nil }
        return Date().timeIntervalSince(cadence.at) < 3 ? cadence.value : 0
    }

    func scan(_ on: Bool) {
        scanning = on
        if on { begin() }
        guard let central, central.state == .poweredOn else { return tell() }
        if on { central.scanForPeripherals(withServices: [Self.heart, Self.cycling]) } else { central.stopScan() }
        tell()
    }

    func add(_ id: String) {
        guard let uuid = UUID(uuidString: id), let sensor = found[uuid] else { return }
        saved[id] = [sensor.name, sensor.kind]
        central?.connect(sensor.device)
        tell()
    }

    func forget(_ id: String) {
        saved[id] = nil
        if let uuid = UUID(uuidString: id), let sensor = found[uuid] { central?.cancelPeripheralConnection(sensor.device) }
        tell()
    }

    /// Lets go of the sensors when nothing needs them, to save battery.
    func setAwake(_ on: Bool) {
        awake = on
        guard let central, central.state == .poweredOn else { return }
        if on { reconnect() } else {
            central.stopScan()
            scanning = false
            for sensor in found.values where sensor.device.state != .disconnected { central.cancelPeripheralConnection(sensor.device) }
        }
    }

    var summary: [String: Any] {
        var state = "off"
        switch central?.state {
        case nil: state = "new"
        case .poweredOn: state = "on"
        case .unauthorized: state = "denied"
        case .unknown, .resetting: state = "wait"
        default: break
        }
        let remembered = saved
        var list: [[String: Any]] = remembered.map { id, about in
            let on = UUID(uuidString: id).flatMap { found[$0] }?.device.state == .connected
            var item: [String: Any] = ["id": id, "name": about.first ?? "Sensor", "kind": about.last ?? "heart", "saved": true, "on": on]
            if on, let value = about.last == "heart" ? heartNow : cadenceNow { item["value"] = value }
            return item
        }
        if scanning {
            list += found.filter { remembered[$0.key.uuidString] == nil }
                .map { ["id": $0.key.uuidString, "name": $0.value.name, "kind": $0.value.kind, "saved": false, "on": false] }
        }
        list.sort { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
        return ["type": "sensors", "state": state, "scanning": scanning, "list": list]
    }

    private func begin() {
        if central == nil { central = CBCentralManager(delegate: self, queue: .main, options: [CBCentralManagerOptionShowPowerAlertKey: false]) }
    }

    private func tell() { changed(summary) }

    private func connected(kind: String) -> Bool {
        saved.contains { id, about in about.last == kind && UUID(uuidString: id).flatMap { found[$0] }?.device.state == .connected }
    }

    /// A connection request has no time limit: it completes whenever the sensor wakes up.
    private func reconnect() {
        guard let central, awake else { return }
        let ids = saved.keys.compactMap(UUID.init)
        for device in central.retrievePeripherals(withIdentifiers: ids) {
            let about = saved[device.identifier.uuidString]
            found[device.identifier] = Found(device: device, name: about?.first ?? "Sensor", kind: about?.last ?? "heart")
            if device.state == .disconnected { central.connect(device) }
        }
    }

    // MARK: Bluetooth

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        if central.state == .poweredOn {
            reconnect()
            if scanning { central.scanForPeripherals(withServices: [Self.heart, Self.cycling]) }
        }
        tell()
    }

    func centralManager(_ central: CBCentralManager, didDiscover device: CBPeripheral, advertisementData: [String: Any], rssi: NSNumber) {
        guard found[device.identifier] == nil else { return }
        let services = advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID] ?? []
        let kind = services.contains(Self.heart) ? "heart" : "cadence"
        let name = advertisementData[CBAdvertisementDataLocalNameKey] as? String ?? device.name ?? (kind == "heart" ? "Heart rate sensor" : "Cadence sensor")
        found[device.identifier] = Found(device: device, name: name, kind: kind)
        tell()
    }

    func centralManager(_ central: CBCentralManager, didConnect device: CBPeripheral) {
        device.delegate = self
        device.discoverServices([Self.heart, Self.cycling])
        tell()
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect device: CBPeripheral, error: Error?) { again(device) }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral device: CBPeripheral, error: Error?) {
        lastCrank = nil
        again(device)
    }

    private func again(_ device: CBPeripheral) {
        if awake, saved[device.identifier.uuidString] != nil { central?.connect(device) }
        tell()
    }

    func peripheral(_ device: CBPeripheral, didDiscoverServices error: Error?) {
        for service in device.services ?? [] {
            device.discoverCharacteristics([Self.heartValue, Self.cyclingValue], for: service)
        }
    }

    func peripheral(_ device: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for value in service.characteristics ?? [] where value.uuid == Self.heartValue || value.uuid == Self.cyclingValue {
            device.setNotifyValue(true, for: value)
        }
    }

    func peripheral(_ device: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        guard let data = characteristic.value else { return }
        let bytes = [UInt8](data)
        if characteristic.uuid == Self.heartValue { readHeart(bytes) } else { readCrank(bytes) }
        if scanning || Date().timeIntervalSince(lastSent) >= 2 {
            lastSent = Date()
            tell()
        }
    }

    /// The first bit of the flags says whether the rate takes one byte or two.
    private func readHeart(_ b: [UInt8]) {
        guard b.count >= 2 else { return }
        let value = b[0] & 1 == 0 ? Int(b[1]) : b.count >= 3 ? Int(b[1]) | Int(b[2]) << 8 : 0
        if value > 25, value < 240 { heartRate = (value, Date()) }
    }

    /// Total crank turns and the time of the last one, in 1/1024 s. Both wrap round at 65536.
    private func readCrank(_ b: [UInt8]) {
        guard let flags = b.first, flags & 2 != 0 else { return }
        let i = flags & 1 != 0 ? 7 : 1
        guard b.count >= i + 4 else { return }
        let turns = UInt16(b[i]) | UInt16(b[i + 1]) << 8, time = UInt16(b[i + 2]) | UInt16(b[i + 3]) << 8
        defer { lastCrank = (turns, time) }
        guard let last = lastCrank else { return }
        let extra = Int(turns &- last.turns), gap = Int(time &- last.time)
        guard extra > 0, gap > 0 else { return }
        let rate = extra * 60 * 1024 / gap
        if rate < 220 { cadence = (rate, Date()) }
    }
}
