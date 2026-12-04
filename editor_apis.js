const {commandOptions, attributeOptions} = require('./utils')
const { BasicInformationCluster } = require( "@matter/main/clusters");
const os = require('os');

module.exports =  function(RED) {

//List Interfaces
RED.httpAdmin.get('/_mattercontroller/interfaces', RED.auth.needsPermission('admin.write'), function(req,res){
    let interfaces = os.networkInterfaces()
    let output = []
    for (let i in interfaces) {
        for (let i2 in interfaces[i]) {
            if (!interfaces[i][i2].internal && interfaces[i][i2].family == "IPv6")
                output.push(i)
        }
    }
    let uniqueOutput = output.filter(function(elem, pos) {
        return output.indexOf(elem) == pos;
    })
    res.send(uniqueOutput)
})

// List Devices
const DEVICE_LIST_TIMEOUT_MS = 30000

// Child endpoints of a (legacy) matter.js Endpoint. `childEndpoints` is a Map,
// so always go through getChildEndpoints() which returns an array.
function childrenOf(ep) {
    if (typeof ep.getChildEndpoints === 'function') return ep.getChildEndpoints()
    return []
}

// Short device-type name for an endpoint, e.g. "MA-onofflight" -> "onofflight"
function endpointTypeName(ep) {
    const name = ep.name || ''
    return name.split('-')[1] || name || 'endpoint'
}

// Recursively list every descendant of `ep`, labelled relative to `parentLabel`.
// Endpoints nested below a bridged device (e.g. the relays of a bridged
// multi-channel switch) don't carry Bridged Device Basic Information, so they
// are named after their parent plus their device type and endpoint number.
function addDescendants(devices, nodeId, ep, parentLabel) {
    childrenOf(ep).forEach((child) => {
        const label = `${parentLabel} / ${endpointTypeName(child)} (ep${child.number})`
        devices[`${nodeId}-${child.number}`] = label
        addDescendants(devices, nodeId, child, label)
    })
}

async function readNodeLabel(clusterClient) {
    try {
        return await clusterClient.getNodeLabelAttribute()
    } catch {
        return '(unknown)'
    }
}

async function listNodeDevices(conn, nodeId, devices) {
    const endpoints = conn.getDevices()
    if (endpoints.length == 1 && endpoints[0].deviceType == 14) { // Bridge (Aggregator)
        await Promise.all(childrenOf(endpoints[0]).map(async (ep) => {
            const bridgedInfo = ep.getClusterClientById(57)
            const label = bridgedInfo ? await readNodeLabel(bridgedInfo) : `(unknown)`
            devices[`${nodeId}-${ep.number}`] = label
            addDescendants(devices, nodeId, ep, label)
        }))
    } else if (endpoints.length == 1) { // Simple Device
        const ep = endpoints[0]
        const label = await readNodeLabel(conn.getRootClusterClient(BasicInformationCluster))
        devices[`${nodeId}-${ep.number}`] = label
        addDescendants(devices, nodeId, ep, label)
    } else { // Composed Device
        const nodeLabel = await readNodeLabel(conn.getRootClusterClient(BasicInformationCluster))
        endpoints.forEach((ep) => {
            const label = `${nodeLabel}-${endpointTypeName(ep)}`
            devices[`${nodeId}-${ep.number}`] = label
            addDescendants(devices, nodeId, ep, label)
        })
    }
}

RED.httpAdmin.get('/_mattercontroller/:id/devices/', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.id)
    if (!ctrl_node) {
        res.sendStatus(404)
        return
    }
    const devices = {}
    const nodes = ctrl_node.commissioningController.getCommissionedNodes()
    const work = Promise.all(nodes.map((nodeId) =>
        ctrl_node.commissioningController.connectNode(nodeId)
        .then((conn) => listNodeDevices(conn, nodeId, devices))
        .catch((error) => {
            RED.log.warn(`Matter: Could not list devices for node ${nodeId}: ${error.message}`)
        })
    ))
    // Respond with whatever has been gathered if some nodes are slow/unreachable
    let timer
    const timeout = new Promise((resolve) => { timer = setTimeout(resolve, DEVICE_LIST_TIMEOUT_MS) })
    Promise.race([work, timeout]).then(() => {
        clearTimeout(timer)
        res.send(devices)
    })
})

// List Clusters
RED.httpAdmin.get('/_mattercontroller/:cid/device/:did/clusters', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.cid)
    let nodeID = BigInt(req.params.did.split('-')[0])
    let epID = Number(req.params.did.split('-')[1]) 
    if (ctrl_node){
        ctrl_node.commissioningController.connectNode(nodeID)
        .then((conn) => {
            let ep = conn.getDeviceById(epID)
            let cl = ep.getAllClusterClients()
            let clusterList = {}
            cl.forEach((c) => {
                clusterList[c.id] = c.name
            })
            res.send(clusterList)
        })
        .catch((error) => {
            RED.log.warn(`Matter: Could not list clusters: ${error.message}`)
            res.sendStatus(502)
        })
    }
    else {
        res.sendStatus(404);  
    }
})
// List Commands
RED.httpAdmin.get('/_mattercontroller/:cid/device/:did/cluster/:clid/commands', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.cid)
    let nodeID = BigInt(req.params.did.split('-')[0])
    let epID = Number(req.params.did.split('-')[1]) 
    if (ctrl_node){
        ctrl_node.commissioningController.connectNode(nodeID)
        .then((conn) => {
            let ep = conn.getDeviceById(epID)
            let cmds = ep.getClusterClientById(Number(req.params.clid)).commands
            res.send(Object.keys(cmds))
        })
        .catch((error) => {
            RED.log.warn(`Matter: Could not list commands: ${error.message}`)
            res.sendStatus(502)
        })
    }
    else {
        res.sendStatus(404);  
    }
})

// Get Command options
RED.httpAdmin.get('/_mattermodel/cluster/:clid/command/:cmd/options', RED.auth.needsPermission('admin.write'), function(req,res){
        let data = commandOptions(req.params.clid, req.params.cmd)
        res.send(data)
})

// List Attributes
RED.httpAdmin.get('/_mattercontroller/:cid/device/:did/cluster/:clid/attributes', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.cid)
    let nodeID = BigInt(req.params.did.split('-')[0])
    let epID = Number(req.params.did.split('-')[1])
    if (ctrl_node){
        ctrl_node.commissioningController.connectNode(nodeID)
        .then((conn) => {
            let ep = conn.getDeviceById(epID)
            let atrs = ep.getClusterClientById(Number(req.params.clid)).attributes
            res.send(Object.keys(atrs))
        })
        .catch((error) => {
            RED.log.warn(`Matter: Could not list attributes: ${error.message}`)
            res.sendStatus(502)
        })
    }
    else {
        res.sendStatus(404);  
    }
})

// List Writable Attributes
RED.httpAdmin.get('/_mattercontroller/:cid/device/:did/cluster/:clid/attributes_writable', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.cid)
    let nodeID = BigInt(req.params.did.split('-')[0])
    let epID = Number(req.params.did.split('-')[1])
    if (ctrl_node){
        ctrl_node.commissioningController.connectNode(nodeID)
        .then((conn) => {
            let ep = conn.getDeviceById(epID)
            let atrs = ep.getClusterClientById(Number(req.params.clid)).attributes
            let response = []
            Object.keys(atrs).forEach((k) => {
                // matter.js 0.17+ exposes writability on the schema model
                const a = atrs[k].attribute
                if (a?.schema?.writable ?? a?.writable) {
                    response.push(k)
                }
            })
            res.send(response)
        })
        .catch((error) => {
            RED.log.warn(`Matter: Could not list writable attributes: ${error.message}`)
            res.sendStatus(502)
        })
    }
    else {
        res.sendStatus(404);  
    }
})

// List Events
RED.httpAdmin.get('/_mattercontroller/:cid/device/:did/cluster/:clid/events', RED.auth.needsPermission('admin.write'), function(req,res){
    let ctrl_node = RED.nodes.getNode(req.params.cid)
    let nodeID = BigInt(req.params.did.split('-')[0])
    let epID = Number(req.params.did.split('-')[1]) || 0
    if (ctrl_node){
        ctrl_node.commissioningController.connectNode(nodeID)
        .then((conn) => {
            let ep = conn.getDeviceById(epID)
            let events = ep.getClusterClientById(Number(req.params.clid)).events
            res.send(Object.keys(events))
        })
        .catch((error) => {
            RED.log.warn(`Matter: Could not list events: ${error.message}`)
            res.sendStatus(502)
        })
    }
    else {
        res.sendStatus(404);  
    }
})

// Get Attribute options
RED.httpAdmin.get('/_mattermodel/cluster/:clid/attribute/:attr/options', RED.auth.needsPermission('admin.write'), function(req,res){
    let data = attributeOptions(req.params.clid, req.params.attr)
    res.send(data)
})

RED.httpAdmin.get('/_mattercontroller/homedir', RED.auth.needsPermission('admin.write'), function(req,res){
    const homedir = require('os').homedir();
    res.send(homedir)
})

}