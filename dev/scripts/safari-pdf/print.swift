import AppKit
import ApplicationServices

// Отдельный процесс для каждой вкладки запускается только на одноразовой машине GitHub.
struct PrintError: Error, CustomStringConvertible {
    let description: String
    // В сообщении сохраняем стадию, на которой остановился системный диалог.
    init(_ message: String) { description = message }
}

// Ждём фактической готовности окна или файла с ограничением на каждый этап.
func waitFor<T>(_ stage: String, seconds: TimeInterval = 20, _ probe: () throws -> T?) throws -> T {
    print(stage)
    fflush(stdout)
    let deadline = Date().addingTimeInterval(seconds)
    repeat {
        if let result = try probe() { return result }
        // AppKit обновляет сведения об активном приложении на очередном обороте главного цикла.
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.3))
    } while Date() < deadline
    throw PrintError("Истекло время ожидания. \(stage)")
}

// Часть элементов исчезает при замене панели печати на панель сохранения.
func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else { return nil }
    return result
}

// Приводим доступные подписи к одному виду для разных версий системных панелей.
func labels(_ element: AXUIElement) -> [String] {
    var names: [String] = []
    for key in ["AXTitle", "AXDescription", "AXHelp", "AXIdentifier", "AXValue"] {
        if let value = attribute(element, key) as? String {
            names.append(value.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".… ")))
        }
    }
    return names
}

// Обходим только интерфейс Safari. Не ищем кнопку PDF внутри самой страницы или в меню «Файл».
func controls(_ app: AXUIElement) -> [AXUIElement] {
    var queue = (attribute(app, "AXWindows") as? [AXUIElement]) ?? []
    var result: [AXUIElement] = []
    var index = 0
    while index < queue.count && index < 1200 {
        let node = queue[index]
        index += 1
        let role = attribute(node, "AXRole") as? String ?? ""
        if role == "AXWebArea" || role == "AXToolbar" { continue }
        if ["AXSheet", "AXWindow", "AXButton", "AXMenuButton", "AXPopUpButton", "AXMenuItem", "AXTextField"].contains(role) {
            result.append(node)
        }
        queue += (attribute(node, "AXChildren") as? [AXUIElement]) ?? []
    }
    return result
}

// Не отправляем события ввода, если фокус ушёл из Safari в другое приложение.
func checkSafari() throws {
    guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == "com.apple.Safari" else {
        throw PrintError("Safari не на переднем плане")
    }
}

// Клавиши отправляются в настоящий графический сеанс, включая системную панель сохранения.
func key(_ code: CGKeyCode, _ flags: CGEventFlags = []) throws {
    try checkSafari()
    for down in [true, false] {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else {
            throw PrintError("Не удалось создать событие клавиатуры")
        }
        event.flags = flags
        event.post(tap: .cghidEventTap)
    }
    Thread.sleep(forTimeInterval: 0.25)
}

// Вставляем путь целиком, не полагаясь на раскладку клавиатуры.
func paste(_ value: String) throws {
    NSPasteboard.general.clearContents()
    guard NSPasteboard.general.setString(value, forType: .string) else { throw PrintError("Буфер обмена недоступен") }
    try key(9, .maskCommand)
}

// Нажимаем только распознанный элемент. Системную кнопку отправки на принтер не используем.
func press(_ element: AXUIElement) throws {
    try checkSafari()
    // Меню может удерживать синхронный вызов до выбора пункта. Результат подтверждаем новой панелью или файлом.
    AXUIElementSetMessagingTimeout(element, 3)
    let result = AXUIElementPerformAction(element, "AXPress" as CFString)
    guard result == .success || result == .cannotComplete else {
        throw PrintError("Не удалось нажать \(labels(element)): \(result.rawValue)")
    }
}

// В разных версиях macOS кнопка PDF сразу открывает сохранение либо показывает меню.
func selectPDF(_ app: AXUIElement) throws -> AXUIElement {
    var opened = false
    var selected = false
    // Состояния панели определяем по доступным действиям, а не по координатам.
    return try waitFor("Ожидание PDF → Save as PDF в панели печати", seconds: 40) {
        let elements = controls(app)
        var pdf: AXUIElement?
        var menuItem: AXUIElement?
        for element in elements {
            let role = attribute(element, "AXRole") as? String ?? ""
            let names = labels(element)
            if role == "AXButton" && names.contains("save") && opened { return element }
            if role == "AXMenuItem" && names.contains("save as pdf") { menuItem = element }
            if ["AXButton", "AXMenuButton", "AXPopUpButton"].contains(role) &&
                (names.contains("pdf") || names.contains("save as pdf") || names.contains("pdf menu")) {
                if pdf == nil || role == "AXButton" { pdf = element }
            }
        }
        if !opened, let button = pdf {
            print("Найдена кнопка PDF в панели печати")
            try press(button)
            opened = true
        } else if opened && !selected, let item = menuItem {
            print("Выбран пункт Save as PDF")
            try press(item)
            selected = true
        }
        return nil
    }
}

// Проверяем именно записанный Safari документ и растеризуем его единственный лист для анализа цветов.
func renderPage(_ pdf: URL, _ preview: URL) throws {
    // Safari записывает файл асинхронно, поэтому ждём читаемого каталога страниц.
    let document: CGPDFDocument = try waitFor("Ожидание файла \(pdf.lastPathComponent)", seconds: 45) {
        guard FileManager.default.fileExists(atPath: pdf.path),
              let doc = CGPDFDocument(pdf as CFURL), doc.numberOfPages > 0 else { return nil }
        return doc
    }
    guard document.numberOfPages == 1, let page = document.page(at: 1) else {
        throw PrintError("Ожидалась одна страница, получено \(document.numberOfPages)")
    }
    let box = page.getBoxRect(.cropBox)
    guard box.width > 0 && box.height > 0 else { throw PrintError("Пустая область печати") }
    let scale = 1800 / max(box.width, box.height)
    let size = CGRect(x: 0, y: 0, width: (box.width * scale).rounded(), height: (box.height * scale).rounded())
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: Int(size.width), height: Int(size.height),
                              bitsPerComponent: 8, bytesPerRow: 0, space: space,
                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
        throw PrintError("Не удалось создать изображение страницы")
    }
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    ctx.fill(size)
    ctx.concatenate(page.getDrawingTransform(.cropBox, rect: size, rotate: 0, preserveAspectRatio: true))
    ctx.drawPDFPage(page)
    guard let image = ctx.makeImage(),
          let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
        throw PrintError("Не удалось прочитать изображение страницы")
    }
    try data.write(to: preview)
}

// Расширение в локальном проекте сигнализирует о готовности только после загрузки миниатюр и фокусировки кнопки.
func exportGraph(_ view: String, to directory: URL) throws {
    guard AXIsProcessTrusted() else { throw PrintError("У процесса runner нет разрешения Accessibility") }
    // Дожидаемся обычного окна Safari, открытого через Launch Services.
    let app: AXUIElement = try waitFor("Ожидание локального графа \(view) в Safari", seconds: 80) {
        guard let safari = NSWorkspace.shared.frontmostApplication, safari.bundleIdentifier == "com.apple.Safari" else { return nil }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        for window in (attribute(app, "AXWindows") as? [AXUIElement]) ?? [] {
            let title = attribute(window, "AXTitle") as? String ?? ""
            if title.contains("VNV-error-") { throw PrintError(title) }
            if title.contains("VNV-ready-\(view)") { return app }
        }
        return nil
    }
    try key(49) // Пробел активирует штатную кнопку сохранения графа.
    let save = try selectPDF(app)
    let name = "graph-\(view)"
    print("Сохранение \(name).pdf")
    // Имя файла выделено в поле «Save As». Расширение добавляет системная панель.
    Thread.sleep(forTimeInterval: 0.6)
    try key(0, .maskCommand)
    try paste(name)
    // Cmd+Shift+G позволяет выбрать точный каталог, даже если панель свёрнута.
    try key(5, [.maskCommand, .maskShift])
    Thread.sleep(forTimeInterval: 0.5)
    try paste(directory.path + "/")
    Thread.sleep(forTimeInterval: 0.6)
    try key(36)
    Thread.sleep(forTimeInterval: 0.8)
    try press(save)
    try renderPage(directory.appendingPathComponent(name + ".pdf"), directory.appendingPathComponent(name + ".png"))
}

do {
    guard CommandLine.arguments.count == 3, ["full", "resources"].contains(CommandLine.arguments[1]) else {
        throw PrintError("Ожидался тип графа и путь к каталогу результатов")
    }
    try exportGraph(CommandLine.arguments[1], to: URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true))
} catch {
    // Выводим только структуру панелей Safari, без содержимого страницы и снимков рабочего стола.
    print("Ошибка проверки Safari: \(error)")
    if AXIsProcessTrusted(), let safari = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Safari").first {
        for node in controls(AXUIElementCreateApplication(safari.processIdentifier)).prefix(80) {
            print(attribute(node, "AXRole") as? String ?? "", labels(node).prefix(2))
        }
    }
    exit(1)
}
