// Export changes are confined to a uniquely identified, disposable duplicate.
// No app preferences, dialog mode, clipboard or original document are changed.
function previewProfile(d) {
    return d.colorProfileType === ColorProfile.NONE ? null : d.colorProfileName;
}
function previewBits(d) {
    if (d.bitsPerChannel === BitsPerChannelType.EIGHT) return 8;
    if (d.bitsPerChannel === BitsPerChannelType.SIXTEEN) return 16;
    if (d.bitsPerChannel === BitsPerChannelType.THIRTYTWO) return 32;
    return 1;
}
// Photoshop can reject activeChannels (-25920) while a layer mask is targeted.
// Query only the two identity fields, without selecting a different channel.
function previewChannelProperty(property, mask) {
    var ref = new ActionReference();
    var key = stringIDToTypeID(property);
    ref.putProperty(stringIDToTypeID('property'), key);
    if (mask)
        ref.putEnumerated(stringIDToTypeID('channel'), stringIDToTypeID('channel'), stringIDToTypeID('mask'));
    else
        ref.putEnumerated(stringIDToTypeID('channel'), stringIDToTypeID('ordinal'), stringIDToTypeID('targetEnum'));
    var value = executeActionGet(ref);
    return property === 'itemIndex' ? value.getInteger(key) : value.getString(key);
}
function previewSelectedChannels(d) {
    var active, names = [];
    try {
        active = d.activeChannels;
    } catch (e) {
        if (e.number !== -25920 || app.activeDocument.id !== d.id) throw e;
        var ref = new ActionReference(), key = stringIDToTypeID('hasUserMask');
        ref.putProperty(stringIDToTypeID('property'), key);
        ref.putIdentifier(stringIDToTypeID('layer'), d.activeLayer.id);
        if (!executeActionGet(ref).getBoolean(key)) throw e;
        var index = previewChannelProperty('itemIndex', false);
        if (index < 1 || index !== previewChannelProperty('itemIndex', true)) throw e;
        var name = previewChannelProperty('channelName', false);
        if (!name || name !== previewChannelProperty('channelName', true)) throw e;
        return {maskLayer: d.activeLayer.id, index: index, name: name};
    }
    for (var i = 0; i < active.length; i++) names.push(active[i].name);
    return names;
}
function previewSnapshot(d) {
    var selection = null, channels = [];
    try {
        var b = d.selection.bounds;
        selection = [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')];
    } catch (e) {}
    for (var i = 0; i < d.channels.length; i++) channels.push([d.channels[i].name, String(d.channels[i].kind)]);
    var selected = previewSelectedChannels(d);
    return encode({document: describe(d), bits: previewBits(d), profile: previewProfile(d),
        channels: channels, activeChannels: selected, paths: d.pathItems.length,
        activeLayer: d.activeLayer.id, historyCount: d.historyStates.length,
        historyName: d.activeHistoryState.name, selection: selection});
}
function renderPreview(source, options) {
    var mode = source.mode, bits = previewBits(source), png = options.format === 'PNG';
    if (mode !== DocumentMode.RGB && mode !== DocumentMode.CMYK && mode !== DocumentMode.GRAYSCALE)
        throw Error('Preview supports RGB, CMYK or grayscale; prepare other modes in a separate authorized copy');
    if (bits !== 8 && bits !== 16)
        throw Error('HDR/32-bit and other bit depths require an explicit rendering decision; source unchanged');
    if (png && mode === DocumentMode.CMYK && options.colorPolicy !== 'srgb')
        throw Error('PNG cannot preserve CMYK; choose color_policy=srgb for an agreed screen preview');
    if (!png && bits === 16 && !options.allow8BitConversion)
        throw Error('16-bit JPEG needs allow_8bit_conversion=true; use PNG to retain 16-bit data');
    var before = previewSnapshot(source), dialogMode = app.displayDialogs;
    var copy = null, copyId = null, closed = false, error = null, receipt = null;
    try {
        copy = source.duplicate(options.temporaryName, true);
        copyId = copy.id;
        if (copyId === source.id || copy.name !== options.temporaryName)
            throw Error('Temporary document identity mismatch');
        app.activeDocument = copy;
        copy.selection.deselect();
        // Extra alpha/spot channels and paths belong to the editable source, not
        // to its composite preview. Transparency of the merged pixels is retained.
        for (var c = copy.channels.length - 1; c >= 0; c--)
            if (copy.channels[c].kind !== ChannelType.COMPONENT) copy.channels[c].remove();
        copy.pathItems.removeAll();
        if (options.colorPolicy === 'srgb')
            copy.convertProfile('sRGB IEC61966-2.1', Intent.RELATIVECOLORIMETRIC, true, true);
        if (!png) {
            if (copy.layers[copy.layers.length - 1].isBackgroundLayer)
                copy.layers[copy.layers.length - 1].isBackgroundLayer = false;
            var color = new SolidColor();
            color.rgb.hexValue = options.background.substring(1);
            var background = copy.artLayers.add();
            background.name = 'Preview background';
            copy.selection.selectAll();
            copy.selection.fill(color, ColorBlendMode.NORMAL, 100, false);
            copy.selection.deselect();
            background.move(copy.layers[copy.layers.length - 1], ElementPlacement.PLACEAFTER);
            copy.flatten();
            if (bits === 16) copy.bitsPerChannel = BitsPerChannelType.EIGHT;
        }
        var file = File(options.path);
        if (file.exists) throw Error('Staged output already exists');
        var saveOptions;
        if (png) {
            // The DOM's PNGSaveOptions does not expose profile embedding. Specify
            // it on this single save action; app.displayDialogs remains untouched.
            var descriptor = new ActionDescriptor();
            var pngOptions = new ActionDescriptor();
            pngOptions.putEnumerated(stringIDToTypeID('PNGInterlaceType'), stringIDToTypeID('PNGInterlaceType'), stringIDToTypeID('PNGInterlaceNone'));
            descriptor.putObject(stringIDToTypeID('as'), stringIDToTypeID('PNGFormat'), pngOptions);
            descriptor.putPath(stringIDToTypeID('in'), file);
            descriptor.putInteger(stringIDToTypeID('documentID'), copy.id);
            descriptor.putBoolean(stringIDToTypeID('copy'), true);
            descriptor.putBoolean(stringIDToTypeID('lowerCase'), true);
            descriptor.putBoolean(stringIDToTypeID('embedProfiles'), true);
            executeAction(stringIDToTypeID('save'), descriptor, DialogModes.NO);
        } else {
            saveOptions = new JPEGSaveOptions();
            saveOptions.quality = options.jpegQuality;
            saveOptions.embedColorProfile = true;
            saveOptions.formatOptions = FormatOptions.STANDARDBASELINE;
            copy.saveAs(file, saveOptions, true, Extension.LOWERCASE);
        }
        receipt = {widthPx: source.width.as('px'), heightPx: source.height.as('px'),
            outputMode: String(copy.mode), outputBits: previewBits(copy), profileName: previewProfile(copy),
            colorPolicy: options.colorPolicy, jpegBackground: options.background};
    } catch (e) {
        error = String(e);
    } finally {
        if (copy && copyId !== source.id && copy.id === copyId && copy.name === options.temporaryName) {
            try { copy.close(SaveOptions.DONOTSAVECHANGES); closed = true; }
            catch (closeError) { error = (error || '') + '; temporary preview could not close: ' + String(closeError); }
        }
        app.activeDocument = source;
    }
    if (previewSnapshot(source) !== before || app.displayDialogs !== dialogMode)
        throw Error('Source or dialog setting changed unexpectedly; inspect before continuing');
    if (error) throw Error(error);
    if (!closed) throw Error('Temporary preview is still open; inspect before continuing');
    receipt.ok = true;
    receipt.sourcePreserved = true;
    receipt.temporaryDocumentClosed = true;
    receipt.document = describe(source);
    return receipt;
}
